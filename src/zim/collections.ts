import { signal } from '@preact/signals';
import { blobSource, ZimArchive, ZimError } from './archive';
import { DOWNLOAD_HOST, downloadUrl, entryKey, type CatalogEntry, type LiveFile } from './catalog';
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
export const adding = signal<{ id: string; title: string; done: number; total: number; download?: boolean } | null>(null);

/** Why a copy or download ended early: cancelled (nothing kept) or paused (resumable). */
export class TransferStopped extends Error {
  readonly cancelled: boolean;
  readonly paused: boolean;
  constructor(message: string, cancelled: boolean, paused: boolean) {
    super(message);
    this.cancelled = cancelled;
    this.paused = paused;
  }
}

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
    else w?.reject(new TransferStopped(ev.cancelled ? 'Cancelled.' : ev.message, ev.cancelled, !!ev.paused));
  });
  worker.addEventListener('error', () => {
    for (const w of waiting.values()) w.reject(new TransferStopped('Writing stopped. The device may be out of space.', false, true));
    waiting.clear();
    worker = null;
  });
  return worker;
}

function runJob(req: Extract<FilesRequest, { type: 'copy' | 'download' }>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    waiting.set(req.id, { resolve, reject });
    filesWorker().postMessage(req satisfies FilesRequest);
  });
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
  try {
    // Held while copying, so another tab tidying up doesn't take the file for a leftover.
    await withLock(() => runJob({ type: 'copy', id, name, file }));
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

/** Stop the download under way, keeping what's downloaded so it can carry on later. */
export function pauseDownload(): void {
  const a = adding.value;
  if (a?.download && worker) worker.postMessage({ type: 'pause', id: a.id } satisfies FilesRequest);
}

/** A download from Kiwix that hasn't finished: under way, paused, or cut off by closing the page. */
export interface PendingDownload {
  id: string;
  file: string;
  /** The catalog entry it's for (`entryKey`). */
  key: string;
  title: string;
  url: string;
  size: number;
  /** Bytes on the device when it last stopped. */
  done: number;
  error?: string;
}

const DOWNLOADS_KEY = 'edgechat:knowledge-downloads';

export function parseDownloads(raw: string | null): PendingDownload[] {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter(
      (d): d is PendingDownload =>
        !!d &&
        typeof d === 'object' &&
        typeof (d as PendingDownload).id === 'string' &&
        /^[\w.-]+\.zim$/.test((d as PendingDownload).file) &&
        typeof (d as PendingDownload).key === 'string' &&
        typeof (d as PendingDownload).title === 'string' &&
        typeof (d as PendingDownload).url === 'string' &&
        (d as PendingDownload).url.startsWith(`${DOWNLOAD_HOST}/`) &&
        typeof (d as PendingDownload).size === 'number' &&
        typeof (d as PendingDownload).done === 'number',
    );
  } catch {
    return [];
  }
}

export const downloads = signal<PendingDownload[]>(parseDownloads(storage()?.getItem(DOWNLOADS_KEY) ?? null));

function saveDownloads(list: PendingDownload[]): void {
  downloads.value = list;
  try {
    storage()?.setItem(DOWNLOADS_KEY, JSON.stringify(list));
  } catch {
    // Kept for this visit.
  }
}

function updateDownload(id: string, patch: Partial<PendingDownload>): void {
  saveDownloads(downloads.value.map((d) => (d.id === id ? { ...d, ...patch } : d)));
}

/** Download a collection from Kiwix's catalog into EdgeChat. */
export async function startDownload(entry: CatalogEntry, live: LiveFile): Promise<Collection | null> {
  if (!canStoreCollections()) throw new ZimError('This browser can’t keep offline collections.');
  const key = entryKey(entry);
  const existing = downloads.value.find((d) => d.key === key);
  if (existing) return resumeDownload(existing.id);
  const id = crypto.randomUUID();
  saveDownloads([
    ...downloads.value,
    { id, file: `${id}.zim`, key, title: entry.title, url: downloadUrl(live), size: live.bytes, done: 0 },
  ]);
  return resumeDownload(id);
}

/**
 * Carry on with a download. Resolves with the collection once it's complete, or null when it
 * was paused or cut off (it stays in `downloads`, with what's done, to resume).
 */
export async function resumeDownload(id: string): Promise<Collection | null> {
  const d = downloads.value.find((x) => x.id === id);
  if (!d) return null;
  if (adding.value) throw new ZimError('Another collection is being added. Wait for it to finish.');
  await requestPersistence();
  adding.value = { id, title: d.title, done: d.done, total: d.size, download: true };
  updateDownload(id, { error: undefined });
  try {
    await withLock(() => runJob({ type: 'download', id, name: d.file, url: d.url, size: d.size }));
  } catch (err) {
    const now = adding.value?.id === id ? adding.value : null;
    if (err instanceof TransferStopped && err.paused) {
      // The server's size is exact; the catalog's is rounded.
      updateDownload(id, { done: now?.done ?? d.done, size: now?.total ?? d.size, error: err.message === 'Paused' ? undefined : err.message });
      return null;
    }
    // Cancelled, or failed in a way resuming won't fix: the worker has deleted the file.
    saveDownloads(downloads.value.filter((x) => x.id !== id));
    if (err instanceof TransferStopped && err.cancelled) return null;
    throw err;
  } finally {
    adding.value = null;
  }
  saveDownloads(downloads.value.filter((x) => x.id !== id));
  try {
    const dir = await opfs();
    const file = await (await dir!.getFileHandle(d.file)).getFile();
    const about = await describe(await ZimArchive.open(blobSource(file)), d.title);
    const c: Collection = { id, file: d.file, size: file.size, addedAt: Date.now(), ...about };
    persist([...collections.value, c]);
    return c;
  } catch (err) {
    await (await opfs())?.removeEntry(d.file).catch(() => undefined);
    throw new ZimError(`The downloaded file couldn’t be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Delete a paused download, or stop and delete one under way. */
export async function discardDownload(id: string): Promise<void> {
  if (adding.value?.id === id && worker) {
    worker.postMessage({ type: 'cancel', id } satisfies FilesRequest);
    return;
  }
  const d = downloads.value.find((x) => x.id === id);
  saveDownloads(downloads.value.filter((x) => x.id !== id));
  if (d) await (await opfs())?.removeEntry(d.file).catch(() => undefined);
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
  // How far each unfinished download got (it may have been cut off without a pause); one whose
  // file is gone starts again from nothing.
  const sizes = new Map<string, number>();
  for (const d of downloads.value) {
    if (!files.has(d.file)) continue;
    const size = await dir
      .getFileHandle(d.file)
      .then((h) => h.getFile())
      .then((f) => f.size)
      .catch(() => d.done);
    sizes.set(d.file, size);
  }
  if (downloads.value.some((d) => (sizes.get(d.file) ?? 0) !== d.done)) {
    saveDownloads(downloads.value.map((d) => ({ ...d, done: sizes.get(d.file) ?? 0 })));
  }
  const keep = new Set([...listed.map((c) => c.file), ...downloads.value.map((d) => d.file)]);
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
