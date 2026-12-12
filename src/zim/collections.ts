import { signal } from '@preact/signals';
import { blobSource, ZimArchive, ZimError } from './archive';
import { searchCollections, type SearchTarget } from './search';
import { KNOWLEDGE_DIR, type FilesEvent, type FilesRequest } from './files-protocol';

/**
 * Offline knowledge collections (Kiwix ZIM files) kept on this device, in the Origin Private
 * File System. The list of them, with what each file says about itself, is kept in
 * localStorage; the files are the truth, so an entry whose file is gone is dropped.
 */
export interface Collection {
  id: string;
  /** File name in the knowledge folder. */
  file: string;
  title: string;
  description?: string;
  language?: string;
  /** When the collection was made, as the file gives it (YYYY-MM-DD). */
  date?: string;
  /** Kiwix's name for it, e.g. `wikipedia_en_top`, and its flavour, e.g. `mini`. */
  name?: string;
  flavour?: string;
  size: number;
  addedAt: number;
}

const KEY = 'edgechat:knowledge';

export function parseCollections(raw: string | null): Collection[] {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter(
      (c): c is Collection =>
        !!c &&
        typeof c === 'object' &&
        typeof (c as Collection).id === 'string' &&
        typeof (c as Collection).file === 'string' &&
        /^[\w.-]+\.zim$/.test((c as Collection).file) &&
        typeof (c as Collection).title === 'string' &&
        typeof (c as Collection).size === 'number' &&
        typeof (c as Collection).addedAt === 'number',
    );
  } catch {
    return [];
  }
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export const collections = signal<Collection[]>(parseCollections(storage()?.getItem(KEY) ?? null));

// Another tab added or removed one: show the same list here. Read as saved now rather than
// taken from the event, which may be older than a change this tab saved since.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) collections.value = savedCollections();
  });
}

/** The list as last saved, by any tab, or this tab's own where nothing can be saved. */
function savedCollections(): Collection[] {
  const s = storage();
  return s ? parseCollections(s.getItem(KEY)) : collections.value;
}

/**
 * Change the list: read it as saved, change that, and save it. Called while holding the files
 * lock (where the browser has Web Locks), so changes from two tabs can't overwrite each other.
 * Throws when the list can't be saved (or there's no storage), with this tab's list left as it was.
 */
function updateCollections(change: (list: Collection[]) => Collection[]): void {
  const s = storage();
  // No storage at all is a failed save too: the list would be gone after a reload, and the
  // startup tidy would then delete the files it no longer lists.
  if (!s) throw new ZimError('This browser can’t save the list of collections.');
  const next = change(parseCollections(s.getItem(KEY)));
  s.setItem(KEY, JSON.stringify(next));
  collections.value = next;
}

/** The Origin Private File System, where the browser has one. */
function opfs(): Promise<FileSystemDirectoryHandle> | null {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage?.getDirectory) return null;
  return storage.getDirectory().then((root) => root.getDirectoryHandle(KNOWLEDGE_DIR, { create: true }));
}

/**
 * Whether this browser can keep collections: the private file system, workers, and Web Locks,
 * without which two tabs changing the list could overwrite each other (iOS Safari 15.2–15.3
 * has the first two but not locks).
 */
export function canStoreCollections(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.storage?.getDirectory &&
    !!navigator.locks &&
    typeof Worker !== 'undefined'
  );
}

const archives = new Map<string, Promise<ZimArchive>>();

/** The collection's archive, opened once and then reused. */
export function openCollection(c: Collection): Promise<ZimArchive> {
  let p = archives.get(c.id);
  if (!p) {
    p = (async () => {
      const dir = await opfs();
      if (!dir) throw new ZimError('This browser can’t keep offline collections.');
      const file = await (await dir.getFileHandle(c.file)).getFile();
      return ZimArchive.open(blobSource(file));
    })();
    archives.set(c.id, p);
    p.catch(() => archives.delete(c.id));
  }
  return p;
}

/** What a ZIM file says about itself. */
export async function describe(archive: ZimArchive, fallbackTitle: string): Promise<Omit<Collection, 'id' | 'file' | 'size' | 'addedAt'>> {
  const [title, description, language, date, name, flavour] = await Promise.all(
    // Absent metadata is null; an error (damaged, or compressed in a way EdgeChat can't read)
    // means the articles won't read either, so the file is turned away.
    ['Title', 'Description', 'Language', 'Date', 'Name', 'Flavour'].map((k) => archive.metadata(k)),
  );
  const clean = (s: string | null | undefined) => s?.trim() || undefined;
  return {
    title: clean(title) ?? fallbackTitle,
    description: clean(description),
    language: clean(language),
    date: clean(date),
    name: clean(name),
    flavour: clean(flavour),
  };
}

/** A copy in progress: what's being added and how far it's got. */
export const adding = signal<{ id: string; title: string; done: number; total: number } | null>(null);

let worker: Worker | null = null;
/** Copies asked to stop, including any not yet handed to the worker. */
const stopping = new Set<string>();
const waiting = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();

function filesWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./files.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-files' });
  worker.addEventListener('message', (e: MessageEvent<FilesEvent>) => {
    const ev = e.data;
    if (ev.type === 'progress') {
      if (adding.value?.id === ev.id) adding.value = { ...adding.value, done: ev.done, total: ev.total };
      return;
    }
    const w = waiting.get(ev.id);
    waiting.delete(ev.id);
    if (ev.type === 'done') w?.resolve();
    else w?.reject(new Error(ev.cancelled ? 'Cancelled.' : ev.message));
  });
  worker.addEventListener('error', () => {
    for (const w of waiting.values()) w.reject(new Error('Copying stopped. The device may be out of space.'));
    waiting.clear();
    worker = null;
  });
  return worker;
}

/**
 * Add a ZIM file picked on this device. It's checked and described first, so a wrong file is
 * turned away before anything is copied, then copied into the private file system so it stays
 * available offline (a picked file can't be read again after the page closes).
 */
export async function addFromFile(file: File): Promise<Collection> {
  if (!canStoreCollections()) throw new ZimError('This browser can’t keep offline collections.');
  if (adding.value) throw new ZimError('Another collection is being added. Wait for it to finish.');
  const id = crypto.randomUUID();
  const name = `${id}.zim`;
  // Taken before anything is awaited, so a second pick can't start alongside this one.
  adding.value = { id, title: file.name, done: 0, total: file.size };
  try {
    const archive = await ZimArchive.open(blobSource(file));
    const about = await describe(archive, file.name.replace(/\.zim$/i, ''));
    await requestPersistence();
    if (adding.value?.id === id) adding.value = { ...adding.value, title: about.title };
    const c: Collection = { id, file: name, size: file.size, addedAt: Date.now(), ...about };
    // Held while copying and saving the list, so another tab tidying up doesn't take the file
    // for a leftover, and its own changes to the list aren't lost.
    await withLock(async () => {
      await copy(id, name, file);
      try {
        updateCollections((list) => [...list, c]);
      } catch {
        // Not listed, it would be deleted as a leftover anyway: say so now and free the space.
        await (await opfs())?.removeEntry(name).catch(() => undefined);
        throw new ZimError('The collection couldn’t be saved to the list. The device may be out of space.');
      }
    });
    return c;
  } finally {
    stopping.delete(id);
    adding.value = null;
  }
}

function copy(id: string, name: string, file: File): Promise<void> {
  // Stopped while checking the file or waiting for the lock: nothing to copy.
  if (stopping.has(id)) return Promise.reject(new Error('Cancelled.'));
  return new Promise<void>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    filesWorker().postMessage({ type: 'copy', id, name, file } satisfies FilesRequest);
  });
}

export function cancelAdd(): void {
  const a = adding.value;
  if (!a) return;
  stopping.add(a.id);
  worker?.postMessage({ type: 'cancel', id: a.id } satisfies FilesRequest);
}

export async function removeCollection(id: string): Promise<void> {
  const shown = collections.value.find((x) => x.id === id);
  // Gone from this screen at once, even while another tab's copy holds the lock.
  collections.value = collections.value.filter((x) => x.id !== id);
  await withLock(async () => {
    const c = savedCollections().find((x) => x.id === id) ?? shown;
    if (!c) return;
    try {
      updateCollections((list) => list.filter((x) => x.id !== id));
    } catch {
      // The list can't be saved: the startup tidy drops the entry once its file is gone.
    }
    archives.delete(id);
    await (await opfs())?.removeEntry(c.file).catch(() => undefined);
  });
}

/**
 * Drop list entries whose file is gone (the browser cleared storage) and files nothing lists
 * (a copy cut off when the page closed). Run once at startup, when no copy is under way.
 */
export async function tidyCollections(): Promise<void> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // Without Web Locks another tab's copy can't be told from a leftover: leave files alone.
  if (!locks) return;
  await locks.request(LOCK, { ifAvailable: true }, async (lock) => {
    if (lock) await tidy();
  });
}

async function tidy(): Promise<void> {
  const dir = await opfs()?.catch(() => null);
  if (!dir || adding.value) return;
  const files = new Set<string>();
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) files.add(name);
  // The list as saved now, not as this tab loaded it: another tab may have added to it since.
  const saved = savedCollections();
  const listed = saved.filter((c) => files.has(c.file));
  if (listed.length !== saved.length) {
    try {
      updateCollections((list) => list.filter((c) => files.has(c.file)));
    } catch {
      collections.value = listed;
    }
  }
  const keep = new Set(saved.map((c) => c.file));
  for (const name of files) if (!keep.has(name) && !adding.value) await dir.removeEntry(name).catch(() => undefined);
}

const LOCK = 'edgechat-knowledge-files';

/** Run `fn` holding the files lock, shared by every tab. Without Web Locks nothing changes. */
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return Promise.reject(new ZimError('This browser can’t keep offline collections.'));
  return locks.request(LOCK, fn);
}

async function requestPersistence(): Promise<void> {
  try {
    if (!(await navigator.storage.persisted?.())) await navigator.storage.persist?.();
  } catch {
    // Not offered: the browser decides.
  }
}

/** Search every collection on the device for a factual question's search phrase. */
export async function searchOffline(query: string, signal?: AbortSignal): ReturnType<typeof searchCollections> {
  const list = collections.value;
  const opened = await Promise.allSettled(
    list.map(async (c): Promise<SearchTarget> => ({ id: c.id, title: c.title, archive: await openCollection(c) })),
  );
  const targets = opened.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!targets.length && opened.length) throw new ZimError('Your offline collections couldn’t be opened.');
  const unopened = list.filter((_, i) => opened[i]!.status === 'rejected').map((c) => c.title);
  const found = await searchCollections(targets, query, { signal });
  return { ...found, skipped: [...unopened, ...found.skipped] };
}
