/**
 * Your notes, for the model to answer from. Notes are split into passages and stored in
 * IndexedDB on this device. Passages are embedded in the background by a small sentence model
 * (all-MiniLM-L6-v2, ~23 MB, downloaded once) so questions can match them by meaning as well as
 * by keywords. Nothing about your notes leaves the device.
 */
import { signal } from '@preact/signals';
import { embed } from '../llm/engine';
import { chunkText } from './chunk';
import { EXPLICIT_THRESHOLDS, searchPassages, type Hit, type Passage } from './search';
import { clearNotes, deleteNote, listNotes, saveNote, toExport, type Note, type NoteExport } from './store';

export const EMBED_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const MAX_NOTE_CHARS = 200_000;

export const notes = signal<Note[]>([]);
/** Background indexing progress, or null when everything is indexed. */
export const indexing = signal<{
  done: number;
  total: number;
  download?: { loaded: number; total: number };
} | null>(null);
/** Why meaning-based search isn't available (keyword search still works), or null. */
export const semanticError = signal<string | null>(null);
export const notesError = signal<string | null>(null);

let loaded: Promise<void> | null = null;

export function loadNotes(): Promise<void> {
  loaded ??= listNotes().then(
    (all) => {
      notes.value = all;
      void indexPending();
    },
    () => {
      notesError.value = "Notes can't be saved in this browser right now.";
    },
  );
  return loaded;
}

function put(note: Note): void {
  notes.value = [note, ...notes.value.filter((n) => n.id !== note.id)].sort((a, b) => b.updatedAt - a.updatedAt);
  saveNote(note).then(
    () => (notesError.value = null),
    () => (notesError.value = "Couldn't save your notes on this device. Export them from Settings to keep them."),
  );
}

/** A title from the note's first line when none is given. */
export function noteTitle(title: string, text: string): string {
  const t = title.trim() || text.trim().split('\n')[0]?.trim() || 'Untitled note';
  return t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t;
}

export function addNote(title: string, text: string): Note | null {
  const body = text.trim().slice(0, MAX_NOTE_CHARS);
  if (!body) return null;
  const now = Date.now();
  const note: Note = {
    id: crypto.randomUUID(),
    title: noteTitle(title, body),
    text: body,
    createdAt: now,
    updatedAt: now,
    chunks: chunkText(body).map((t) => ({ text: t })),
  };
  put(note);
  void indexPending();
  return note;
}

export async function removeNote(id: string): Promise<void> {
  notes.value = notes.value.filter((n) => n.id !== id);
  await deleteNote(id).catch(() => undefined);
}

export async function removeAllNotes(): Promise<void> {
  notes.value = [];
  await clearNotes().catch(() => undefined);
}

export function exportNotes(): NoteExport[] {
  return toExport(notes.value);
}

/** Add notes from an export file, keeping the newer copy of any note that's already here. */
export function importNotes(items: NoteExport[]): number {
  let added = 0;
  for (const n of items) {
    const existing = notes.value.find((x) => x.id === n.id);
    if (existing && existing.updatedAt >= n.updatedAt) continue;
    put({ ...n, chunks: chunkText(n.text).map((t) => ({ text: t })) });
    added++;
  }
  if (added) void indexPending();
  return added;
}

const indexed = (n: Note) => n.embedModel === EMBED_MODEL && n.chunks.every((c) => c.vector);

let indexRun: Promise<void> | null = null;

/** Embed every note that isn't yet, one note at a time. Safe to call often. */
export function indexPending(): Promise<void> {
  // Cleared in a later microtask, after the assignment, even when there's nothing to do.
  indexRun ??= runIndex().finally(() => (indexRun = null));
  return indexRun;
}

async function runIndex(): Promise<void> {
  try {
    for (;;) {
      const todo = notes.value.filter((n) => !indexed(n));
      if (!todo.length) break;
      const total = notes.value.length;
      const note = todo[0];
      if (!note) break;
      indexing.value = { done: total - todo.length, total };
      const vectors = await embed(
        EMBED_MODEL,
        note.chunks.map((c) => c.text),
        (l, t) =>
          (indexing.value = {
            done: total - todo.length,
            total,
            download: { loaded: l, total: t },
          }),
      );
      if (vectors.length !== note.chunks.length) throw new Error('The search model returned no result.');
      semanticError.value = null;
      // The note may have been deleted while it was being embedded.
      if (!notes.value.some((n) => n.id === note.id)) continue;
      put({
        ...note,
        embedModel: EMBED_MODEL,
        chunks: note.chunks.map((c, i) => ({ ...c, vector: vectors[i] })),
      });
    }
  } catch (err) {
    semanticError.value = err instanceof Error ? err.message : String(err);
  } finally {
    indexing.value = null;
  }
}

function passages(): Passage[] {
  return notes.value.flatMap((n) =>
    n.chunks.map((c) => ({
      noteId: n.id,
      title: n.title,
      text: c.text,
      vector: n.embedModel === EMBED_MODEL ? c.vector : undefined,
    })),
  );
}

/**
 * Passages from your notes that answer the question, best first. Uses meaning and keywords when
 * the embedding model is available, keywords alone otherwise. `explicit` (the question asked
 * for your notes) lowers the bar for what counts as relevant. Pass `semantic: false` when the
 * model worker is busy (e.g. loading a chat model) to answer from keywords right away.
 */
export async function searchNotes(query: string, { explicit = false, semantic = true } = {}): Promise<Hit[]> {
  await loadNotes();
  if (!notes.value.length) return [];
  let vector: Float32Array | undefined;
  if (semantic) {
    try {
      [vector] = await embed(EMBED_MODEL, [query]);
      semanticError.value = null;
    } catch (err) {
      semanticError.value = err instanceof Error ? err.message : String(err);
    }
  }
  return searchPassages(query, passages(), vector, explicit ? EXPLICIT_THRESHOLDS : {});
}
