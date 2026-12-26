/**
 * Word indexes for offline collections, kept in IndexedDB one word per record, so a search reads
 * only the few words it asks about and never loads a whole index into memory. Used by the worker
 * that builds them and by the page that searches them.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { INDEX_VERSION, type BuiltIndex } from './fulltext';

export interface IndexMeta {
  version: number;
  articles: number;
  terms: number;
  builtAt: number;
}

interface FulltextDB extends DBSchema {
  /** `${collection id}\u0000${word}` → postings. */
  postings: { key: string; value: Uint32Array };
  meta: { key: string; value: IndexMeta };
  /** Collections removed for good, so a build still running in another tab can't save after. */
  removed: { key: string; value: number };
}

let dbPromise: Promise<IDBPDatabase<FulltextDB>> | null = null;
function db(): Promise<IDBPDatabase<FulltextDB>> {
  dbPromise ??= openDB<FulltextDB>('edgechat-fulltext', 2, {
    upgrade(d, from) {
      if (from < 1) {
        d.createObjectStore('postings');
        d.createObjectStore('meta');
      }
      if (from < 2) d.createObjectStore('removed');
    },
  });
  return dbPromise;
}

const key = (id: string, term: string) => `${id}\u0000${term}`;
const range = (id: string) => IDBKeyRange.bound(`${id}\u0000`, `${id}\u0001`, false, true);

/** Records written per transaction: big enough to be quick, small enough not to stall. */
const BATCH = 2000;

/**
 * Run `fn` holding the collection's index lock, shared by every tab and worker, so one tab's save
 * can't be cut through by another's save or a removal. Without Web Locks (Safari before 15.4) it
 * just runs.
 */
export function withIndexLock<T>(id: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // With `signal`, a stop while waiting for another tab's save gives up the wait at once.
  return locks ? locks.request(`edgechat-index:${id}`, signal ? { signal } : {}, fn) : fn();
}

/** The index of a collection removed for good can't be saved again (ids are never reused). */
export class RemovedError extends Error {
  constructor() {
    super('This collection was removed.');
  }
}

/**
 * Replace a collection's index. The meta record goes last, so a half-written index never counts;
 * one that stops part way (an error, or `signal`) is deleted again before the error is thrown.
 */
export function saveIndex(
  id: string,
  built: BuiltIndex,
  { onProgress, signal }: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<IndexMeta> {
  return withIndexLock(id, async () => {
    const d = await db();
    const stopped = () => {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    };
    stopped();
    if ((await d.get('removed', id)) !== undefined) throw new RemovedError();
    await removeRecords(id);
    const entries = [...built.postings];
    try {
      for (let i = 0; i < entries.length; i += BATCH) {
        stopped();
        const tx = d.transaction('postings', 'readwrite');
        for (const [term, list] of entries.slice(i, i + BATCH)) void tx.store.put(Uint32Array.from(list), key(id, term));
        await tx.done;
        onProgress?.(Math.min(entries.length, i + BATCH), entries.length);
      }
      stopped();
      const meta: IndexMeta = { version: INDEX_VERSION, articles: built.articles, terms: entries.length, builtAt: Date.now() };
      await d.put('meta', meta, id);
      return meta;
    } catch (err) {
      await removeRecords(id).catch(() => undefined);
      throw err;
    }
  }, signal);
}

/** A collection's index details, if it has a current one. */
export async function readMeta(id: string): Promise<IndexMeta | null> {
  const m = await (await db()).get('meta', id);
  return m && m.version === INDEX_VERSION ? m : null;
}

/** Read one word's postings. */
export async function lookup(id: string, term: string): Promise<Uint32Array | undefined> {
  return (await db()).get('postings', key(id, term));
}

/**
 * Delete a collection's index, after any save of it (in this tab or another) has stopped. With
 * `forGood`, when the collection itself is removed, no later save of it is accepted either.
 */
export function deleteIndex(id: string, { forGood = false } = {}): Promise<void> {
  return withIndexLock(id, async () => {
    if (forGood) await (await db()).put('removed', Date.now(), id);
    await removeRecords(id);
  });
}

async function removeRecords(id: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['postings', 'meta'], 'readwrite');
  await Promise.all([tx.objectStore('postings').delete(range(id)), tx.objectStore('meta').delete(id), tx.done]);
}
