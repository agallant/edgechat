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

function persist(list: Collection[]): void {
  collections.value = list;
  try {
    storage()?.setItem(KEY, JSON.stringify(list));
  } catch {
    // The list still works for this visit.
  }
}

/** The Origin Private File System, where the browser has one. */
function opfs(): Promise<FileSystemDirectoryHandle> | null {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage?.getDirectory) return null;
  return storage.getDirectory().then((root) => root.getDirectoryHandle(KNOWLEDGE_DIR, { create: true }));
}

export function canStoreCollections(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory && typeof Worker !== 'undefined';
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
    ['Title', 'Description', 'Language', 'Date', 'Name', 'Flavour'].map((k) => archive.metadata(k).catch(() => null)),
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
  const archive = await ZimArchive.open(blobSource(file));
  const about = await describe(archive, file.name.replace(/\.zim$/i, ''));
  const id = crypto.randomUUID();
  const name = `${id}.zim`;
  await requestPersistence();
  adding.value = { id, title: about.title, done: 0, total: file.size };
  const copy = () =>
    new Promise<void>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      filesWorker().postMessage({ type: 'copy', id, name, file } satisfies FilesRequest);
    });
  try {
    // Held while copying, so another tab tidying up doesn't take the file for a leftover.
    await withLock(copy);
  } finally {
    adding.value = null;
  }
  const c: Collection = { id, file: name, size: file.size, addedAt: Date.now(), ...about };
  persist([...collections.value, c]);
  return c;
}

export function cancelAdd(): void {
  const a = adding.value;
  if (a && worker) worker.postMessage({ type: 'cancel', id: a.id } satisfies FilesRequest);
}

export async function removeCollection(id: string): Promise<void> {
  const c = collections.value.find((x) => x.id === id);
  if (!c) return;
  persist(collections.value.filter((x) => x.id !== id));
  archives.delete(id);
  const dir = await opfs();
  await dir?.removeEntry(c.file).catch(() => undefined);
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
  const listed = collections.value.filter((c) => files.has(c.file));
  if (listed.length !== collections.value.length) persist(listed);
  const keep = new Set(listed.map((c) => c.file));
  for (const name of files) if (!keep.has(name) && !adding.value) await dir.removeEntry(name).catch(() => undefined);
}

const LOCK = 'edgechat-knowledge-files';

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request(LOCK, fn) : fn();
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
  const opened = await Promise.allSettled(
    collections.value.map(async (c): Promise<SearchTarget> => ({ id: c.id, title: c.title, archive: await openCollection(c) })),
  );
  const targets = opened.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!targets.length && opened.length) throw new ZimError('Your offline collections couldn’t be opened.');
  return searchCollections(targets, query, { signal });
}
