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
  /** How many times each collection's index has been removed: a build saves only if it hasn't changed since it started. */
  epochs: { key: string; value: number };
}

export const UPGRADE_BLOCKED = 'Close EdgeChat in your other tabs, then try again: the search index is being updated.';

let dbPromise: Promise<IDBPDatabase<FulltextDB>> | null = null;
function db(): Promise<IDBPDatabase<FulltextDB>> {
  dbPromise ??= new Promise((resolve, reject) => {
    let gaveUp = false;
    openDB<FulltextDB>('edgechat-fulltext', 2, {
      upgrade(d, from) {
        if (from < 1) {
          d.createObjectStore('postings');
          d.createObjectStore('meta');
        }
        if (from < 2) {
          d.createObjectStore('removed');
          d.createObjectStore('epochs');
        }
      },
      // An older version is open in another tab and won't let go: fail now rather than wait, so
      // searches fall back to titles and a build says what to do.
      blocked() {
        gaveUp = true;
        dbPromise = null;
        reject(new Error(UPGRADE_BLOCKED));
      },
      // A newer version wants to upgrade: let it, and open again on the next call.
      blocking(_current, _next, event) {
        dbPromise = null;
        (event.target as IDBDatabase).close();
      },
      terminated() {
        dbPromise = null;
      },
    }).then(
      (d) => (gaveUp ? d.close() : resolve(d)),
      (e: unknown) => {
        dbPromise = null;
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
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

/**
 * A save refused because the collection, or its index, was removed (in any tab) after the build
 * began. Ids are never reused, so a collection removed for good refuses every later save.
 */
export class RemovedError extends Error {
  constructor(message = 'This collection was removed.') {
    super(message);
  }
}

/** Read when a build starts, and passed to `saveIndex`: a removal of the index meanwhile voids the save. */
export async function indexEpoch(id: string): Promise<number> {
  return (await (await db()).get('epochs', id)) ?? 0;
}

/**
 * Replace a collection's index. The meta record goes last, so a half-written index never counts;
 * one that stops part way (an error, or `signal`) is deleted again before the error is thrown.
 */
export function saveIndex(
  id: string,
  built: BuiltIndex,
  { onProgress, signal, epoch }: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal; epoch?: number } = {},
): Promise<IndexMeta> {
  return withIndexLock(id, async () => {
    const d = await db();
    const stopped = () => {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    };
    stopped();
    if ((await d.get('removed', id)) !== undefined) throw new RemovedError();
    if (epoch !== undefined && (await d.get('epochs', id)) !== (epoch || undefined)) {
      throw new RemovedError('The index was removed while it was being built.');
    }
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
    const d = await db();
    if (forGood) await d.put('removed', Date.now(), id);
    // Any build already reading won't save over this removal.
    await d.put('epochs', ((await d.get('epochs', id)) ?? 0) + 1, id);
    await removeRecords(id);
  });
}

/**
 * Remove the indexes of collections that are no longer listed: a removal whose cleanup failed
 * (storage full, the tab closed) is finished here, at the next startup.
 */
export async function pruneIndexes(listed: ReadonlySet<string>): Promise<void> {
  const d = await db();
  const ids = new Set([...(await d.getAllKeys('meta')), ...(await d.getAllKeys('epochs'))]);
  // And collections with postings but no record of them (a save cut off before its meta): one
  // step per collection, skipping straight past each one's words.
  let cursor = await d.transaction('postings').store.openKeyCursor();
  while (cursor) {
    const k = cursor.key;
    const id = k.slice(0, k.indexOf('\u0000'));
    ids.add(id);
    cursor = await cursor.continue(`${id}\u0001`);
  }
  for (const id of ids) {
    if (listed.has(id)) continue;
    // Marked removed already and nothing left: done on an earlier startup. Otherwise mark it now,
    // even with no records left, so a build still running elsewhere can't save it back.
    const marked = (await d.get('removed', id)) !== undefined;
    const left = (await d.get('meta', id)) !== undefined || (await d.count('postings', range(id))) > 0;
    if (left || !marked) await deleteIndex(id, { forGood: true });
  }
}

async function removeRecords(id: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['postings', 'meta'], 'readwrite');
  await Promise.all([tx.objectStore('postings').delete(range(id)), tx.objectStore('meta').delete(id), tx.done]);
}
