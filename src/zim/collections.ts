import { signal } from '@preact/signals';
import { formatBytes } from '../llm/cache';
import { blobSource, ZimArchive, ZimError } from './archive';
import { checkedDownloadUrl, downloadUrl, entryKey, type CatalogEntry, type LiveFile } from './catalog';
import { searchCollections, type SearchTarget } from './search';
import { KNOWLEDGE_DIR, type FilesEvent, type FilesRequest } from './files-protocol';
import { searchIndex } from './fulltext';
import { deleteIndex, lookup, pruneIndexes, readMeta, type IndexMeta } from './fulltext-store';
import type { IndexEvent, IndexRequest } from './index-protocol';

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
/** Copies and downloads asked to stop, including any not yet handed to the worker. */
const stopping = new Map<string, 'cancel' | 'pause'>();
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
  // Stopped while checking the file or waiting for the lock: nothing to do.
  const why = stopping.get(req.id);
  if (why) return Promise.reject(new TransferStopped(why === 'pause' ? 'Paused' : 'Cancelled.', why === 'cancel', why === 'pause'));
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
      await runJob({ type: 'copy', id, name, file });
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

export function cancelAdd(): void {
  const a = adding.value;
  if (!a) return;
  stopping.set(a.id, 'cancel');
  worker?.postMessage({ type: 'cancel', id: a.id } satisfies FilesRequest);
}

/** Stop the download under way, keeping what's downloaded so it can carry on later. */
export function pauseDownload(): void {
  const a = adding.value;
  if (!a?.download || stopping.get(a.id) === 'cancel') return;
  stopping.set(a.id, 'pause');
  worker?.postMessage({ type: 'pause', id: a.id } satisfies FilesRequest);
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
        checkedDownloadUrl((d as PendingDownload).url) === (d as PendingDownload).url &&
        typeof (d as PendingDownload).size === 'number' &&
        typeof (d as PendingDownload).done === 'number',
    );
  } catch {
    return [];
  }
}

export const downloads = signal<PendingDownload[]>(parseDownloads(storage()?.getItem(DOWNLOADS_KEY) ?? null));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === DOWNLOADS_KEY) downloads.value = savedDownloads();
  });
}

/** The downloads as last saved, by any tab, or this tab's own where nothing can be saved. */
function savedDownloads(): PendingDownload[] {
  const s = storage();
  return s ? parseDownloads(s.getItem(DOWNLOADS_KEY)) : downloads.value;
}

/**
 * Change the downloads as saved (by any tab) and save them. Throws when they can't be saved,
 * with this tab's list left as it was; with no storage at all they're kept for this visit.
 */
function updateDownloads(change: (list: PendingDownload[]) => PendingDownload[]): void {
  const next = change(savedDownloads());
  storage()?.setItem(DOWNLOADS_KEY, JSON.stringify(next));
  downloads.value = next;
}

/** Note how a download got on. Not saving it only costs a little progress shown after a reload. */
function updateDownload(id: string, patch: Partial<PendingDownload>): void {
  try {
    updateDownloads((list) => list.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  } catch {
    downloads.value = downloads.value.map((d) => (d.id === id ? { ...d, ...patch } : d));
  }
}

/** Forget a download. Not saved, it's dropped by tidying once its file is gone or listed. */
function dropDownload(id: string): void {
  try {
    updateDownloads((list) => list.filter((d) => d.id !== id));
  } catch {
    downloads.value = downloads.value.filter((d) => d.id !== id);
  }
}

/** Free space the browser will give EdgeChat, or null when it doesn't say. */
async function freeSpace(): Promise<number | null> {
  try {
    const e = await navigator.storage.estimate?.();
    return e?.quota === undefined ? null : Math.max(0, e.quota - (e.usage ?? 0));
  } catch {
    return null;
  }
}

/** Download a collection from Kiwix's catalog into EdgeChat. */
export async function startDownload(entry: CatalogEntry, live: LiveFile): Promise<Collection | null> {
  if (!canStoreCollections()) throw new ZimError('This browser can’t keep offline collections.');
  if (adding.value) throw new ZimError('Another collection is being added. Wait for it to finish.');
  const key = entryKey(entry);
  const existing = savedDownloads().find((d) => d.key === key);
  if (existing) return resumeDownload(existing.id);
  const id = crypto.randomUUID();
  try {
    updateDownloads((list) => [
      ...list,
      { id, file: `${id}.zim`, key, title: entry.title, url: downloadUrl(live), size: live.bytes, done: 0 },
    ]);
  } catch {
    // Not saved, it couldn't be resumed or tidied: don't start what can't be kept track of.
    throw new ZimError('The download couldn’t be saved to the list. The device may be out of space.');
  }
  return resumeDownload(id);
}

/**
 * Carry on with a download. Resolves with the collection once it's complete, or null when it
 * was paused or cut off (it stays in `downloads`, with what's done, to resume).
 */
export async function resumeDownload(id: string): Promise<Collection | null> {
  const first = savedDownloads().find((x) => x.id === id);
  if (!first) return null;
  if (adding.value) throw new ZimError('Another collection is being added. Wait for it to finish.');
  // Taken before anything is awaited, so nothing else can start alongside this one.
  adding.value = { id, title: first.title, done: first.done, total: first.size, download: true };
  try {
    await requestPersistence();
    updateDownload(id, { error: undefined });
    // Held while downloading and saving the lists, so another tab tidying up doesn't take the
    // file for a leftover, and its own changes to the lists aren't lost.
    return await withLock(async () => {
      // Read again now: another tab may have finished or deleted it while this one waited.
      const d = savedDownloads().find((x) => x.id === id);
      if (!d || savedCollections().some((c) => c.id === id || c.file === d.file)) {
        if (d) dropDownload(id);
        return null;
      }
      // Only what's left to fetch has to fit, going by the file itself: the saved progress can
      // lag behind it (the page closed mid-download). Turned away here, what's downloaded is kept.
      const onDisk = await opfs()
        ?.then((dir) => dir.getFileHandle(d.file))
        .then((h) => h.getFile())
        .then((f) => f.size)
        .catch(() => 0);
      if (onDisk !== undefined && onDisk !== d.done) updateDownload(id, { done: onDisk });
      const left = d.size - (onDisk ?? d.done);
      const free = await freeSpace();
      if (free !== null && left > free) {
        throw new ZimError(`Not enough space to finish: ${formatBytes(left)} more is needed, and this browser offers EdgeChat ${formatBytes(free)}.`);
      }
      try {
        await runJob({ type: 'download', id, name: d.file, url: d.url, size: d.size });
      } catch (err) {
        const now = adding.value?.id === id ? adding.value : null;
        if (err instanceof TransferStopped && err.paused) {
          // The server's size is exact; the catalog's is rounded.
          updateDownload(id, { done: now?.done ?? d.done, size: now?.total ?? d.size, error: err.message === 'Paused' ? undefined : err.message });
          return null;
        }
        // Cancelled, or failed in a way resuming won't fix: the worker has deleted the file.
        dropDownload(id);
        if (err instanceof TransferStopped && err.cancelled) return null;
        throw err;
      }
      dropDownload(id);
      let c: Collection;
      try {
        const dir = await opfs();
        const file = await (await dir!.getFileHandle(d.file)).getFile();
        const about = await describe(await ZimArchive.open(blobSource(file)), d.title);
        c = { id, file: d.file, size: file.size, addedAt: Date.now(), ...about };
      } catch (err) {
        await (await opfs())?.removeEntry(d.file).catch(() => undefined);
        throw new ZimError(`The downloaded file couldn’t be read: ${err instanceof Error ? err.message : String(err)}`);
      }
      try {
        updateCollections((list) => [...list, c]);
      } catch {
        // Not listed, it would be deleted as a leftover anyway: say so now and free the space.
        await (await opfs())?.removeEntry(d.file).catch(() => undefined);
        throw new ZimError('The collection couldn’t be saved to the list. The device may be out of space.');
      }
      return c;
    });
  } finally {
    stopping.delete(id);
    adding.value = null;
  }
}

/** Delete a paused download, or stop and delete one under way. */
export async function discardDownload(id: string): Promise<void> {
  if (adding.value?.id === id) {
    stopping.set(id, 'cancel');
    worker?.postMessage({ type: 'cancel', id } satisfies FilesRequest);
    return;
  }
  const shown = downloads.value.find((x) => x.id === id);
  // Gone from this screen at once, even while another tab's download holds the lock.
  downloads.value = downloads.value.filter((x) => x.id !== id);
  await withLock(async () => {
    const d = savedDownloads().find((x) => x.id === id) ?? shown;
    if (!d) return;
    dropDownload(id);
    // Another tab may have finished it while this one waited: the file is a collection now.
    if (savedCollections().some((c) => c.file === d.file)) return;
    await (await opfs())?.removeEntry(d.file).catch(() => undefined);
  });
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
    if (indexing.value?.id === id) cancelSearchIndex();
    // Waits for a save of this index, here or in another tab, to stop first, so none outlives it.
    // If this fails, the startup tidy removes the index of a collection no longer listed.
    await deleteIndex(id, { forGood: true }).catch(() => undefined);
    indexes.value = { ...indexes.value, [id]: null };
    await (await opfs())?.removeEntry(c.file).catch(() => undefined);
  });
}

// ---- Word indexes ----

/** Each collection's word index, once read: null for none. */
export const indexes = signal<Record<string, IndexMeta | null>>({});
/** The index being built, and how far along. */
export const indexing = signal<{ id: string; phase: 'reading' | 'saving'; done: number; total: number } | null>(null);
/** Why the last build stopped, by collection, when it didn't finish. */
export const indexErrors = signal<Record<string, string>>({});

/** Read which collections have an index. */
export async function refreshIndexes(): Promise<void> {
  const list = collections.value;
  const metas = await Promise.all(list.map((c) => readMeta(c.id).catch(() => null)));
  indexes.value = Object.fromEntries(list.map((c, i) => [c.id, metas[i] ?? null]));
}

let indexWorker: Worker | null = null;

/** Build (or rebuild) a collection's word index in a worker. */
export function buildSearchIndex(c: Collection): void {
  // Saves are kept from cutting through each other across tabs by Web Locks, which collections need anyway.
  if (indexing.value || !canStoreCollections()) return;
  indexErrors.value = { ...indexErrors.value, [c.id]: '' };
  indexing.value = { id: c.id, phase: 'reading', done: 0, total: 0 };
  const w = (indexWorker ??= new Worker(new URL('./index.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-index' }));
  const stop = (message: string) => {
    indexing.value = null;
    if (message) indexErrors.value = { ...indexErrors.value, [c.id]: message };
    w.removeEventListener('message', onMessage);
    w.removeEventListener('error', onError);
  };
  /** Show what's stored after a build that didn't finish: the old index, or none if it was replaced. */
  const reread = () =>
    void readMeta(c.id)
      .catch(() => null)
      .then((meta) => {
        if (collections.value.some((x) => x.id === c.id)) indexes.value = { ...indexes.value, [c.id]: meta };
      });
  const onMessage = (e: MessageEvent<IndexEvent>) => {
    const ev = e.data;
    if (ev.id !== c.id) return;
    if (ev.type === 'progress') indexing.value = { id: c.id, phase: ev.phase, done: ev.done, total: ev.total };
    else if (ev.type === 'done') {
      // A collection removed meanwhile has had its index deleted after this save: don't show it.
      if (collections.value.some((x) => x.id === c.id)) indexes.value = { ...indexes.value, [c.id]: ev.meta };
      stop('');
    } else {
      stop(ev.cancelled ? '' : ev.message);
      reread();
    }
  };
  const onError = () => {
    // The worker died (most likely out of memory): a fresh one next time.
    indexWorker = null;
    stop('Building the index stopped. The device may be short of memory.');
    reread();
  };
  w.addEventListener('message', onMessage);
  w.addEventListener('error', onError);
  w.postMessage({ type: 'build', id: c.id, file: c.file } satisfies IndexRequest);
}

export function cancelSearchIndex(): void {
  const id = indexing.value?.id;
  if (id) indexWorker?.postMessage({ type: 'cancel', id } satisfies IndexRequest);
}

export async function removeSearchIndex(id: string): Promise<void> {
  // Waits for a build of it in another tab to finish saving, then removes that too.
  await deleteIndex(id);
  indexes.value = { ...indexes.value, [id]: null };
}

/** The articles a collection's index ranks best for a query, when it has one. */
async function rankedByIndex(target: SearchTarget, query: string, limit: number, signal?: AbortSignal): Promise<number[]> {
  const meta = await readMeta(target.id);
  if (!meta) return [];
  return searchIndex((term) => lookup(target.id, term), meta.articles, query, limit, signal);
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
  // The lists as saved now, not as this tab loaded them: another tab may have added to them since.
  const saved = savedCollections();
  const listed = saved.filter((c) => files.has(c.file));
  if (listed.length !== saved.length) {
    try {
      updateCollections((list) => list.filter((c) => files.has(c.file)));
    } catch {
      collections.value = listed;
    }
  }
  // Indexes whose collection was removed (or whose file is gone) but whose cleanup didn't finish.
  await pruneIndexes(new Set(listed.map((c) => c.id))).catch(() => undefined);
  // How far each unfinished download got (it may have been cut off without a pause); one whose
  // file is gone starts again from nothing.
  const pending = savedDownloads();
  const sizes = new Map<string, number>();
  for (const d of pending) {
    if (!files.has(d.file)) continue;
    const size = await dir
      .getFileHandle(d.file)
      .then((h) => h.getFile())
      .then((f) => f.size)
      .catch(() => d.done);
    sizes.set(d.file, size);
  }
  if (pending.some((d) => (sizes.get(d.file) ?? 0) !== d.done)) {
    try {
      updateDownloads((list) => list.map((d) => ({ ...d, done: sizes.get(d.file) ?? 0 })));
    } catch {
      // Shown from what's on disk next time.
    }
  }
  const keep = new Set([...saved.map((c) => c.file), ...pending.map((d) => d.file)]);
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
  const found = await searchCollections(targets, query, { signal, ranked: rankedByIndex });
  return { ...found, skipped: [...unopened, ...found.skipped] };
}
