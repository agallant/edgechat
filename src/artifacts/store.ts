import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { cleanSheets, storedLength, type SheetPage } from '../sheets/book';
import { cleanFormats, type Formats } from '../sheets/numfmt';

/**
 * Artifacts: things the person makes (documents now; slides, notebooks and sheets later), kept
 * on the device in their own IndexedDB database, apart from the chats.
 */

export type ArtifactKind = 'doc' | 'slides' | 'sheet' | 'notebook';

const KINDS: readonly ArtifactKind[] = ['doc', 'slides', 'sheet', 'notebook'];

export interface Artifact {
  id: string;
  kind: ArtifactKind;
  title: string;
  /** Markdown for a document, a Marp deck for slides, CSV of what was typed (formulas too) for a sheet, JSON cells for a notebook. */
  content: string;
  /** A sheet's number formats, by cell name ("B2" → "#,##0.00"), kept beside its CSV. */
  formats?: Formats;
  /** A sheet file's first sheet's name, when it isn't "Sheet1". */
  sheetName?: string;
  /** A sheet file's other sheets, after the first (which is `content` and `formats`). */
  moreSheets?: SheetPage[];
  createdAt: number;
  updatedAt: number;
  /**
   * Set by every save from a counter shared by all documents that only goes up, so a save from
   * a stale copy (another tab) is caught, even after the document was deleted and imported again.
   */
  rev: number;
}

interface ArtifactDB extends DBSchema {
  artifacts: { key: string; value: Artifact; indexes: { updatedAt: number } };
  /** `rev`: the last revision handed out. */
  meta: { key: string; value: number };
}

let dbPromise: Promise<IDBPDatabase<ArtifactDB>> | null = null;

function db(): Promise<IDBPDatabase<ArtifactDB>> {
  dbPromise ??= openDB<ArtifactDB>('edgechat-artifacts', 2, {
    async upgrade(d, old, _new, tx) {
      if (old < 1) d.createObjectStore('artifacts', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
      if (old < 2) {
        // Start the shared counter above every revision already handed out.
        d.createObjectStore('meta');
        let max = 0;
        for (const a of await tx.objectStore('artifacts').getAll()) max = Math.max(max, a.rev);
        await tx.objectStore('meta').put(max, 'rev');
      }
    },
  });
  return dbPromise;
}

export const MAX_TITLE = 120;
/** A generous cap (about 5 MB of text) that keeps one document from filling the device. */
export const MAX_CONTENT = 5_000_000;

/** The text an artifact keeps, for its size limit: a sheet file's other sheets count too. */
export function artifactLength(a: Pick<Artifact, 'kind' | 'content' | 'moreSheets'>): number {
  return a.kind === 'sheet' ? storedLength(a) : a.content.length;
}

export async function listArtifacts(): Promise<Artifact[]> {
  return (await (await db()).getAllFromIndex('artifacts', 'updatedAt')).reverse();
}

export async function getArtifact(id: string): Promise<Artifact | undefined> {
  return (await db()).get('artifacts', id);
}

export function newDoc(title = 'Untitled document', content = '', now = Date.now(), kind: ArtifactKind = 'doc'): Artifact {
  return { id: crypto.randomUUID(), kind, title, content, createdAt: now, updatedAt: now, rev: 0 };
}

type Tx = IDBPTransaction<ArtifactDB, ('artifacts' | 'meta')[], 'readwrite'>;

/** The next revision: above every one handed out before, and above `stored` (from before the counter). */
async function nextRev(tx: Tx, stored = 0): Promise<number> {
  const meta = tx.objectStore('meta');
  const rev = Math.max((await meta.get('rev')) ?? 0, stored) + 1;
  await meta.put(rev, 'rev');
  return rev;
}

export type SaveResult = { kind: 'saved'; artifact: Artifact } | { kind: 'conflict'; copy: Artifact; deleted: boolean };

/**
 * Save `a`, which was last read or saved at revision `a.rev`. If the stored copy has moved on
 * since (another tab saved it), neither is lost: this one is saved as a new "conflict copy".
 */
export async function saveArtifact(a: Artifact, now = Date.now()): Promise<SaveResult> {
  if (artifactLength(a) > MAX_CONTENT) throw new Error('This document is too large to save on this device.');
  const tx = (await db()).transaction(['artifacts', 'meta'], 'readwrite');
  const store = tx.objectStore('artifacts');
  const stored = await store.get(a.id);
  let result: SaveResult;
  // Saved before (rev > 0) but gone now: another tab deleted it, so it isn't brought back.
  const deleted = !stored && a.rev > 0;
  if ((stored && stored.rev !== a.rev) || deleted) {
    const copy: Artifact = { ...a, id: crypto.randomUUID(), title: conflictTitle(a.title), createdAt: now, updatedAt: now, rev: await nextRev(tx) };
    await store.put(copy);
    result = { kind: 'conflict', copy, deleted };
  } else {
    const saved: Artifact = { ...a, title: cleanTitle(a.title), updatedAt: now, rev: await nextRev(tx, stored?.rev) };
    await store.put(saved);
    result = { kind: 'saved', artifact: saved };
  }
  await tx.done;
  return result;
}

export async function deleteArtifact(id: string): Promise<void> {
  await (await db()).delete('artifacts', id);
}

export function cleanTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'Untitled document';
}

/** Preview for the list: the first line with text in it, without its Markdown markers. */
export function excerpt(markdown: string): string {
  let fenced = false;
  let code = '';
  for (const line of markdown.split('\n')) {
    // A preview needs only the start of a line, and a bound keeps the link pattern below cheap
    // on a long line full of brackets.
    const raw = line.slice(0, 1000).trim();
    if (/^(?:`{3,}|~{3,})/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      code ||= raw;
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(raw)) continue;
    const t = raw
      .replace(/^(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim();
    if (t) return t.slice(0, 120);
  }
  return code.slice(0, 120) || 'Empty';
}

const CONFLICT = ' (conflict copy)';

/** The title with " (conflict copy)" after it, shortened first so the suffix always fits. */
function conflictTitle(title: string): string {
  return `${cleanTitle(title).slice(0, MAX_TITLE - CONFLICT.length).trimEnd()}${CONFLICT}`;
}

// ---- Backup ----

export interface ArtifactExport {
  id: string;
  kind: ArtifactKind;
  title: string;
  content: string;
  formats?: Formats;
  sheetName?: string;
  moreSheets?: SheetPage[];
  createdAt: number;
  updatedAt: number;
}

export function toExport(a: Artifact): ArtifactExport {
  const out: ArtifactExport = { id: a.id, kind: a.kind, title: a.title, content: a.content, createdAt: a.createdAt, updatedAt: a.updatedAt };
  if (a.kind === 'sheet') {
    if (a.formats) out.formats = a.formats;
    if (a.sheetName) out.sheetName = a.sheetName;
    if (a.moreSheets?.length) out.moreSheets = a.moreSheets;
  }
  return out;
}

/** Artifacts from a backup file, keeping only well-formed ones. A file without any is fine. */
export function parseArtifacts(value: unknown): ArtifactExport[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('The artifacts in this file are damaged.');
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  return value
    .filter(
      (a): a is ArtifactExport =>
        !!a &&
        typeof a === 'object' &&
        typeof a.id === 'string' &&
        a.id.length > 0 &&
        a.id.length <= 100 &&
        KINDS.includes(a.kind) &&
        typeof a.title === 'string' &&
        typeof a.content === 'string' &&
        a.content.length <= MAX_CONTENT &&
        num(a.createdAt) &&
        num(a.updatedAt),
    )
    .map((a) => {
      const out: ArtifactExport = { id: a.id, kind: a.kind, title: cleanTitle(a.title), content: a.content, createdAt: a.createdAt, updatedAt: a.updatedAt };
      if (a.kind === 'sheet') {
        const formats = cleanFormats(a.formats);
        if (formats) out.formats = formats;
        Object.assign(out, cleanSheets(a.sheetName, a.moreSheets));
      }
      return out;
    })
    // A sheet file's sheets together must fit as one artifact does.
    .filter((a) => artifactLength(a) <= MAX_CONTENT);
}

/** Add artifacts from a backup, keeping the newer copy when an id is already here. */
export async function importArtifacts(items: ArtifactExport[]): Promise<number> {
  const tx = (await db()).transaction(['artifacts', 'meta'], 'readwrite');
  const store = tx.objectStore('artifacts');
  let added = 0;
  for (const a of items) {
    const existing = await store.get(a.id);
    if (existing && existing.updatedAt >= a.updatedAt) continue;
    await store.put({ ...a, rev: await nextRev(tx, existing?.rev) });
    added++;
  }
  await tx.done;
  return added;
}

export async function clearArtifacts(): Promise<void> {
  await (await db()).clear('artifacts');
}
