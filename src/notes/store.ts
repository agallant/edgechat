import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface NoteChunk {
  text: string;
  /** Unit-length embedding from `Note.embedModel`; missing until the note has been indexed. */
  vector?: Float32Array;
}

export interface Note {
  id: string;
  title: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  chunks: NoteChunk[];
  /** The embedding model the chunk vectors came from. */
  embedModel?: string;
}

/** What goes into an export file: the text only. Vectors are rebuilt after import. */
export type NoteExport = Pick<Note, 'id' | 'title' | 'text' | 'createdAt' | 'updatedAt'>;

interface NotesDB extends DBSchema {
  notes: { key: string; value: Note; indexes: { updatedAt: number } };
}

let dbPromise: Promise<IDBPDatabase<NotesDB>> | null = null;

function db(): Promise<IDBPDatabase<NotesDB>> {
  dbPromise ??= openDB<NotesDB>('edgechat-notes', 1, {
    upgrade(d) {
      d.createObjectStore('notes', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
    },
  });
  // Let a later call try again if the browser refused (e.g. storage blocked).
  dbPromise.catch(() => (dbPromise = null));
  return dbPromise;
}

export async function listNotes(): Promise<Note[]> {
  return (await (await db()).getAllFromIndex('notes', 'updatedAt')).reverse();
}

export async function getNote(id: string): Promise<Note | undefined> {
  return (await db()).get('notes', id);
}

export async function saveNote(note: Note): Promise<void> {
  await (await db()).put('notes', note);
}

/**
 * Save the note unless the stored copy is a later revision of it (or the same revision with other
 * text), in one transaction; returns that stored copy instead when it is.
 */
export async function saveUnlessNewer(note: Note): Promise<Note | null> {
  const tx = (await db()).transaction('notes', 'readwrite');
  const stored = await tx.store.get(note.id);
  const newer = stored && (stored.updatedAt > note.updatedAt || (stored.updatedAt === note.updatedAt && stored.text !== note.text)) ? stored : null;
  if (!newer) await tx.store.put(note);
  await tx.done;
  return newer;
}

export async function deleteNote(id: string): Promise<void> {
  await (await db()).delete('notes', id);
}

export async function clearNotes(): Promise<void> {
  await (await db()).clear('notes');
}

export function toExport(notes: readonly Note[]): NoteExport[] {
  return notes.map(({ id, title, text, createdAt, updatedAt }) => ({ id, title, text, createdAt, updatedAt }));
}

/** The valid notes in an export file's `notes` field (older exports have none). */
export function parseNotes(value: unknown): NoteExport[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (n): n is NoteExport =>
      !!n &&
      typeof n === 'object' &&
      typeof (n as NoteExport).id === 'string' &&
      typeof (n as NoteExport).title === 'string' &&
      typeof (n as NoteExport).text === 'string' &&
      typeof (n as NoteExport).createdAt === 'number' &&
      typeof (n as NoteExport).updatedAt === 'number',
  );
}
