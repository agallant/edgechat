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
import { clearNotes, deleteNote, getNote, listNotes, saveIndexed, saveNote, toExport, type Note, type NoteExport } from './store';

export const EMBED_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const MAX_NOTE_CHARS = 200_000;
/** How long a question waits for its embedding before notes are searched by keywords only. */
export const QUERY_EMBED_WAIT_MS = 2000;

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
/** Changes made while the stored list was still loading, so the listing can't undo them. */
let loading = false;
let removedWhileLoading = new Set<string>();
let clearedWhileLoading = false;
/** Notes whose latest save failed: shown, but not stored, so an import may still replace them. */
const unsaved = new Set<string>();
/**
 * Notes this tab has known to be stored, since they were last deleted: a note here that isn't
 * stored any more was deleted in another tab. (Not the same as not `unsaved`: a stored note's
 * later save may have failed.)
 */
const storedIds = new Set<string>();
/**
 * When the latest write or read that found a note in storage began (a tick). One that began after
 * a clear was announced shows the note was stored after the clear; a save attempt alone doesn't.
 */
const storedAt = new Map<string, number>();
/** Note that `id` was found in (or written to) storage by an operation that began at `since`. */
function markStored(id: string, since: number): void {
  storedIds.add(id);
  storedAt.set(id, Math.max(storedAt.get(id) ?? 0, since));
}
/**
 * When this tab last showed a note it saved (`putAt`), or this or another tab deleted one
 * (`deletedAt`) or cleared them all (`clearedAt`), on a counter that only goes up: a read of the stored notes that started
 * before such a change doesn't undo it when it lands.
 */
let tick = 0;
const putAt = new Map<string, number>();
const deletedAt = new Map<string, number>();
let clearedAt = 0;
const goneSince = (id: string, start: number) => (deletedAt.get(id) ?? 0) > start || clearedAt > start;

// ---- Other tabs ----

/** What a tab tells the others after it changed the stored notes. */
/** A removal names the revision deleted (`updatedAt`), if the deleting tab had one. */
type NotesMessage = { type: 'changed'; id: string } | { type: 'removed'; id: string; updatedAt?: number } | { type: 'cleared' };

const channel: BroadcastChannel | null = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('edgechat-notes') : null;
channel?.addEventListener('message', (e: MessageEvent<NotesMessage>) => void receive(e.data));

function announce(m: NotesMessage): void {
  try {
    channel?.postMessage(m);
  } catch {
    // Other tabs catch up when they next load.
  }
}

const byNewest = (a: Note, b: Note) => b.updatedAt - a.updatedAt;

/** The later revision of a note; at the same revision, the one already indexed. */
function fresher(a: Note | undefined, b: Note | undefined): Note | undefined {
  if (!a || !b) return a ?? b;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  return indexed(b) && !indexed(a) ? b : a;
}

/**
 * Another tab saved, deleted or cleared notes: show the stored state here too. A note edited here
 * more recently, or one this tab has already indexed at the same revision, is kept.
 */
async function receive(m: NotesMessage): Promise<void> {
  try {
    // Another tab's delete or clear counts as one made here: a read already under way here (or
    // a failed delete's recovery) doesn't bring those notes back. Saves read after it still show.
    if (m.type === 'removed') {
      deletedAt.set(m.id, ++tick);
      storedIds.delete(m.id);
      // A later revision here than the one deleted (saved here, or by a third tab, after the
      // delete) stays: a newer edit wins over an older delete. It's written again in case the
      // delete landed after it in storage, unless storage holds a later one still, which is shown.
      const here = notes.value.find((n) => n.id === m.id);
      if (here && m.updatedAt !== undefined && here.updatedAt > m.updatedAt) {
        void putIndexed(here);
        return;
      }
      if (loading) removedWhileLoading.add(m.id);
      notes.value = notes.value.filter((n) => n.id !== m.id);
    } else if (m.type === 'cleared') {
      clearedAt = ++tick;
      if (loading) clearedWhileLoading = true;
      const start = ++tick;
      const stored = await listNotes();
      // Notes saved here since the read began stay known as stored: their saves came after the
      // clear.
      for (const id of [...storedIds]) if ((storedAt.get(id) ?? 0) <= start) storedIds.delete(id);
      for (const n of stored) markStored(n.id, start);
      // The stored notes, less any deleted here meanwhile; then notes saved here while the read
      // ran (whether or not that save has finished) and notes that failed to save here, which
      // stay shown as they would have before.
      const merged = new Map<string, Note>();
      for (const n of stored) if (!goneSince(n.id, start)) merged.set(n.id, n);
      for (const n of notes.value) if (unsaved.has(n.id) || (putAt.get(n.id) ?? 0) > start) merged.set(n.id, n);
      notes.value = [...merged.values()].sort(byNewest);
    } else {
      const start = ++tick;
      const stored = await getNote(m.id);
      // Deleted here while it was read: the read doesn't bring it back.
      if (!stored || goneSince(m.id, start)) return;
      markStored(m.id, start);
      const here = notes.value.find((n) => n.id === m.id);
      if (here && (here.updatedAt > stored.updatedAt || (here.updatedAt === stored.updatedAt && indexed(here) && !indexed(stored)))) return;
      unsaved.delete(m.id);
      notes.value = [stored, ...notes.value.filter((n) => n.id !== m.id)].sort(byNewest);
    }
  } catch {
    // The stored notes can't be read right now; this tab's list stays as it was.
  }
}

/**
 * Read the stored notes once. Rejects when the browser refuses, so callers never take an
 * empty list for the whole collection; the next call tries again.
 */
export function loadNotes(): Promise<void> {
  if (loaded) return loaded;
  loading = true;
  removedWhileLoading = new Set();
  clearedWhileLoading = false;
  loaded = listNotes().then(
    (stored) => {
      loading = false;
      // Notes added, edited or removed while the listing ran win over the stored snapshot.
      const merged = new Map<string, Note>();
      for (const n of clearedWhileLoading ? [] : stored) if (!removedWhileLoading.has(n.id)) merged.set(n.id, n);
      for (const n of merged.values()) storedIds.add(n.id);
      for (const n of notes.value) {
        const old = merged.get(n.id);
        if (!old || old.updatedAt <= n.updatedAt) merged.set(n.id, n);
      }
      notes.value = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      void indexPending();
    },
    (err: unknown) => {
      loading = false;
      loaded = null;
      notesError.value = "Your saved notes can't be read in this browser right now.";
      throw err instanceof Error ? err : new Error(String(err));
    },
  );
  return loaded;
}

/** True once the stored notes have been read successfully. */
async function storedNotesRead(): Promise<boolean> {
  try {
    await loadNotes();
    return true;
  } catch {
    return false;
  }
}

/** Show the note and save it. Rejects (and sets `notesError`) when it couldn't be saved. */
async function put(note: Note): Promise<void> {
  const mine = ++tick;
  putAt.set(note.id, mine);
  notes.value = [note, ...notes.value.filter((n) => n.id !== note.id)].sort((a, b) => b.updatedAt - a.updatedAt);
  try {
    await saveNote(note);
    markStored(note.id, mine);
    unsaved.delete(note.id);
    notesError.value = null;
    announce({ type: 'changed', id: note.id });
  } catch (err) {
    unsaved.add(note.id);
    notesError.value = "Couldn't save your notes on this device. Export them from Settings to keep them.";
    throw err;
  }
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
  // A failed save shows in `notesError`; the note stays usable for this visit.
  put(note).catch(() => undefined);
  void indexPending();
  return note;
}

export async function removeNote(id: string): Promise<void> {
  const before = notes.value;
  const mine = ++tick;
  deletedAt.set(id, mine);
  if (loading) removedWhileLoading.add(id);
  notes.value = notes.value.filter((n) => n.id !== id);
  try {
    await deleteNote(id);
    storedIds.delete(id);
    notesError.value = null;
    const deleted = before.find((n) => n.id === id);
    announce(deleted ? { type: 'removed', id, updatedAt: deleted.updatedAt } : { type: 'removed', id });
  } catch {
    removedWhileLoading.delete(id);
    // Still stored: put it back rather than have it reappear after a reload. Another tab may
    // have saved it while the delete ran (a save this tab's delete kept from showing), so the
    // stored copy is read again, and the later revision of the two comes back.
    const stored = await getNote(id).catch(() => undefined);
    if (stored) storedIds.add(id);
    const back = fresher(before.find((n) => n.id === id), stored);
    // Unless it was deleted or cleared again here meanwhile, or saved here since.
    if (back && !goneSince(id, mine) && !notes.value.some((n) => n.id === id)) notes.value = [back, ...notes.value].sort(byNewest);
    notesError.value = "Couldn't delete that note on this device. Try again.";
  }
}

export async function removeAllNotes(): Promise<void> {
  const before = notes.value;
  const mine = ++tick;
  clearedAt = mine;
  if (loading) clearedWhileLoading = true;
  notes.value = [];
  try {
    await clearNotes();
    storedIds.clear();
    notesError.value = null;
    announce({ type: 'cleared' });
  } catch {
    clearedWhileLoading = false;
    // Still stored: bring them back, next to any note added while the clear ran. The stored
    // notes are read again, since another tab may have saved some meanwhile; for each note the
    // later revision comes back. If they can't be read, the notes from before come back.
    const stored = await listNotes().catch(() => null);
    for (const n of stored ?? []) storedIds.add(n.id);
    const back = new Map<string, Note>(before.map((n) => [n.id, n]));
    for (const n of stored ?? []) back.set(n.id, fresher(back.get(n.id), n)!);
    const shown = new Set(notes.value.map((n) => n.id));
    const restored = [...back.values()].filter((n) => !shown.has(n.id) && !goneSince(n.id, mine));
    notes.value = [...notes.value, ...restored].sort(byNewest);
    notesError.value = "Couldn't delete your notes on this device. Try again.";
  }
}

/** The notes for an export file, or null when the stored notes couldn't be read. */
export async function exportNotes(): Promise<NoteExport[] | null> {
  return (await storedNotesRead()) ? toExport(notes.value) : null;
}

/**
 * Add notes from an export file, keeping the newer copy of any note that's already here.
 * Returns how many were added; throws, saying how many got in, if one couldn't be saved or
 * the stored notes couldn't be read to compare against.
 */
export async function importNotes(items: NoteExport[]): Promise<number> {
  if (!items.length) return 0;
  if (!(await storedNotesRead())) throw new Error("Your notes weren't imported: the notes on this device couldn't be read.");
  let added = 0;
  try {
    for (const n of items) {
      const existing = notes.value.find((x) => x.id === n.id);
      // An older copy never replaces a newer one, saved or not. A copy here at the same
      // revision that failed to save is replaced, so importing again can store it.
      if (existing && (existing.updatedAt > n.updatedAt || (existing.updatedAt === n.updatedAt && !unsaved.has(existing.id)))) continue;
      await put({ ...n, chunks: chunkText(n.text).map((t) => ({ text: t })) });
      added++;
    }
  } catch {
    throw new Error(`Only ${added} of ${items.length} notes could be saved on this device.`);
  } finally {
    if (added) void indexPending();
  }
  return added;
}

/**
 * Save a note's search index. It never goes over a later stored revision (this tab may not have
 * heard of it: a delete that failed, and couldn't read the stored copy back, shows the copy from
 * before), and never brings back a note another tab deleted while it was embedded. Only the
 * index is new, so it doesn't count as an edit here (`putAt`).
 */
async function putIndexed(note: Note): Promise<void> {
  const start = ++tick;
  const same = (n: Note | undefined) => n !== undefined && n.updatedAt === note.updatedAt && n.text === note.text;
  /** Show `next` (or nothing) in place of the note, if it's still the revision that was embedded. */
  const replace = (next: Note | null): boolean => {
    if (goneSince(note.id, start) || !same(notes.value.find((n) => n.id === note.id))) return false;
    notes.value = [...(next ? [next] : []), ...notes.value.filter((n) => n.id !== note.id)].sort(byNewest);
    return true;
  };
  // Shown indexed straight away (and kept so if the write fails, so it isn't embedded again and
  // again); put right below if the stored copy is newer or gone.
  replace(note);
  try {
    const r = await saveIndexed(note, storedIds.has(note.id));
    if (r.kind === 'newer') {
      markStored(note.id, start);
      // The stored copy takes the place of this revision, and of its failed save if it had one;
      // a later revision here (not replaced) keeps its own.
      if (replace(r.note)) unsaved.delete(note.id);
    } else if (r.kind === 'gone') {
      storedIds.delete(note.id);
      replace(null);
    } else {
      markStored(note.id, start);
      unsaved.delete(note.id);
      notesError.value = null;
      announce({ type: 'changed', id: note.id });
    }
  } catch {
    unsaved.add(note.id);
    notesError.value = "Couldn't save your notes on this device. Export them from Settings to keep them.";
  }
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
  let embedded = false;
  try {
    for (;;) {
      const todo = notes.value.filter((n) => !indexed(n));
      if (!todo.length) {
        // Everything is indexed: an earlier failure is over. (A run with nothing to do leaves
        // the error from a failed question as it is.)
        if (embedded) semanticError.value = null;
        break;
      }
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
      embedded = true;
      // The note may have been deleted, edited or replaced by an import while it was embedded:
      // only the revision that was embedded gets these vectors (a replacement is picked up next).
      const current = notes.value.find((n) => n.id === note.id);
      if (!current || current.updatedAt !== note.updatedAt || current.text !== note.text) continue;
      await putIndexed({
        ...current,
        embedModel: EMBED_MODEL,
        chunks: current.chunks.map((c, i) => ({ ...c, vector: vectors[i] })),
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
 * for your notes) lowers the bar for what counts as relevant.
 */
export async function searchNotes(query: string, { explicit = false } = {}): Promise<Hit[]> {
  // A failed read leaves the notes added this visit, which are still worth searching.
  await storedNotesRead();
  if (!notes.value.length) return [];
  let vector: Float32Array | undefined;
  try {
    // The query waits behind background indexing in the embedding worker (or the model's first
    // download), so don't hold the chat for it: past a short wait, search by keywords alone.
    const pending = embed(EMBED_MODEL, [query]);
    // If it loses the race, a later failure is nobody's to report.
    pending.catch(() => undefined);
    const result = await Promise.race([
      pending,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), QUERY_EMBED_WAIT_MS)),
    ]);
    if (!result) return searchPassages(query, passages(), undefined, explicit ? EXPLICIT_THRESHOLDS : {});
    [vector] = result;
    // The model works again (e.g. back online): index what's missing. Its error, if any,
    // stays visible until that indexing succeeds.
    if (notes.value.some((n) => !indexed(n))) void indexPending();
    else semanticError.value = null;
  } catch (err) {
    semanticError.value = err instanceof Error ? err.message : String(err);
  }
  return searchPassages(query, passages(), vector, explicit ? EXPLICIT_THRESHOLDS : {});
}
