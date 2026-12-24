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
}

let dbPromise: Promise<IDBPDatabase<FulltextDB>> | null = null;
function db(): Promise<IDBPDatabase<FulltextDB>> {
  dbPromise ??= openDB<FulltextDB>('edgechat-fulltext', 1, {
    upgrade(d) {
      d.createObjectStore('postings');
      d.createObjectStore('meta');
    },
  });
  return dbPromise;
}

const key = (id: string, term: string) => `${id}\u0000${term}`;
const range = (id: string) => IDBKeyRange.bound(`${id}\u0000`, `${id}\u0001`, false, true);

/** Records written per transaction: big enough to be quick, small enough not to stall. */
const BATCH = 2000;

/** Replace a collection's index. The meta record goes last, so a half-written index never counts. */
export async function saveIndex(id: string, built: BuiltIndex, onProgress?: (done: number, total: number) => void): Promise<IndexMeta> {
  const d = await db();
  await deleteIndex(id);
  const entries = [...built.postings];
  for (let i = 0; i < entries.length; i += BATCH) {
    const tx = d.transaction('postings', 'readwrite');
    for (const [term, list] of entries.slice(i, i + BATCH)) void tx.store.put(Uint32Array.from(list), key(id, term));
    await tx.done;
    onProgress?.(Math.min(entries.length, i + BATCH), entries.length);
  }
  const meta: IndexMeta = { version: INDEX_VERSION, articles: built.articles, terms: entries.length, builtAt: Date.now() };
  await d.put('meta', meta, id);
  return meta;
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

export async function deleteIndex(id: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['postings', 'meta'], 'readwrite');
  await Promise.all([tx.objectStore('postings').delete(range(id)), tx.objectStore('meta').delete(id), tx.done]);
}
