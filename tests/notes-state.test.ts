import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The embedding model runs in a worker; here each call waits until the test releases it.
const embedCalls: { texts: string[]; release: () => void }[] = [];
vi.mock('../src/llm/engine', () => ({
  embed: (_model: string, texts: string[]) =>
    new Promise<Float32Array[]>((resolve) => {
      embedCalls.push({ texts, release: () => resolve(texts.map(() => new Float32Array([1, 0]))) });
    }),
}));

// Store calls that a test can make fail once.
const failNext = { list: false, save: false, remove: false };
vi.mock('../src/notes/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/notes/store')>();
  const once = <A extends unknown[], R>(key: keyof typeof failNext, fn: (...a: A) => Promise<R>) =>
    (...a: A): Promise<R> => {
      if (failNext[key]) {
        failNext[key] = false;
        return Promise.reject(new Error('storage refused'));
      }
      return fn(...a);
    };
  return { ...real, listNotes: once('list', real.listNotes), saveNote: once('save', real.saveNote), deleteNote: once('remove', real.deleteNote) };
});

type NotesModule = typeof import('../src/notes/notes');
type StoreModule = typeof import('../src/notes/store');
let m: NotesModule;
let store: StoreModule;

const tick = () => new Promise((r) => setTimeout(r, 0));
const note = (id: string, text: string, updatedAt: number) => ({ id, title: id, text, createdAt: 1, updatedAt });

beforeEach(async () => {
  vi.resetModules();
  embedCalls.length = 0;
  Object.assign(failNext, { list: false, save: false, remove: false });
  store = await import('../src/notes/store');
  await store.clearNotes();
  m = await import('../src/notes/notes');
});

afterEach(async () => {
  // Let indexing run to the end so it can't leak into the next test. One tick isn't enough on a
  // slow machine: after a release the run still stores vectors, then may ask for the next note.
  let idle = false;
  void m.indexPending().then(() => (idle = true));
  for (let i = 0; !idle && i < 1000; i++) {
    while (embedCalls.length) embedCalls.shift()?.release();
    await tick();
  }
  expect(idle).toBe(true);
});

describe('notes state', () => {
  it('keeps notes added and removed while the stored list loads', async () => {
    await store.saveNote({ ...note('old', 'Stored before.', 5), chunks: [{ text: 'Stored before.' }] });
    await store.saveNote({ ...note('gone', 'Deleted meanwhile.', 4), chunks: [{ text: 'Deleted meanwhile.' }] });
    const loading = m.loadNotes();
    const added = m.addNote('', 'Added while loading.');
    await m.removeNote('gone');
    await loading;
    const ids = m.notes.value.map((n) => n.id);
    expect(ids).toContain('old');
    expect(ids).toContain(added?.id);
    expect(ids).not.toContain('gone');
  });

  it("doesn't take a failed read for an empty collection, and tries again", async () => {
    await store.saveNote({ ...note('kept', 'Stored.', 5), chunks: [{ text: 'Stored.' }] });
    failNext.list = true;
    await expect(m.loadNotes()).rejects.toThrow('storage refused');
    expect(m.notesError.value).toContain("can't be read");
    failNext.list = true;
    expect(await m.exportNotes()).toBeNull();
    failNext.list = true;
    await expect(m.importNotes([note('kept', 'Older copy.', 1)])).rejects.toThrow("weren't imported");
    // Storage works again: the stored note is there, and the older import doesn't replace it.
    expect(await m.importNotes([note('kept', 'Older copy.', 1)])).toBe(0);
    expect(m.notes.value.find((n) => n.id === 'kept')?.text).toBe('Stored.');
  });

  it('reports an import that could only be partly saved', async () => {
    await m.loadNotes();
    failNext.save = true;
    await expect(m.importNotes([note('a', 'One.', 2), note('b', 'Two.', 2)])).rejects.toThrow('Only 0 of 2 notes');
    expect(m.notesError.value).toContain("Couldn't save");
  });

  it('puts a note back when deleting it fails', async () => {
    await m.loadNotes();
    const n = m.addNote('', 'Keep me.');
    await tick();
    failNext.remove = true;
    await m.removeNote(n?.id ?? '');
    expect(m.notes.value.some((x) => x.id === n?.id)).toBe(true);
    expect(m.notesError.value).toContain("Couldn't delete");
  });

  it('keeps a note added while a failed clear was running', async () => {
    await m.loadNotes();
    const old = m.addNote('', 'Old note.');
    await tick();
    const store2 = await import('../src/notes/store');
    const spy = vi.spyOn(store2, 'clearNotes').mockImplementationOnce(async () => {
      m.addNote('', 'Added meanwhile.');
      throw new Error('storage refused');
    });
    await m.removeAllNotes();
    spy.mockRestore();
    const texts = m.notes.value.map((n) => n.text);
    expect(texts).toContain('Added meanwhile.');
    expect(m.notes.value.some((n) => n.id === old?.id)).toBe(true);
  });

  it('stores an imported note on a second try when the first save failed', async () => {
    await m.loadNotes();
    failNext.save = true;
    await expect(m.importNotes([note('x', 'Imported.', 2)])).rejects.toThrow('Only 0 of 1');
    expect(await m.importNotes([note('x', 'Imported.', 2)])).toBe(1);
    expect((await store.listNotes()).some((n) => n.id === 'x')).toBe(true);
  });

  it('keeps a newer unsaved note when an older copy is imported', async () => {
    await m.loadNotes();
    await m.importNotes([note('y', 'Old.', 10)]);
    failNext.save = true;
    await expect(m.importNotes([note('y', 'Newest.', 20)])).rejects.toThrow('Only 0 of 1');
    expect(await m.importNotes([note('y', 'Older.', 5)])).toBe(0);
    expect(m.notes.value.find((n) => n.id === 'y')?.text).toBe('Newest.');
    expect((await store.listNotes()).find((n) => n.id === 'y')?.text).toBe('Old.');
  });

  it('searches by keywords when the embedding worker is busy', async () => {
    await m.loadNotes();
    await m.importNotes([note('w', 'The guest wifi password is tulip42.', 2)]);
    await tick();
    vi.useFakeTimers();
    try {
      const found = m.searchNotes('guest wifi password');
      await vi.advanceTimersByTimeAsync(m.QUERY_EMBED_WAIT_MS);
      expect((await found).map((h) => h.noteId)).toEqual(['w']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the search error until every note is indexed', async () => {
    await m.loadNotes();
    await m.importNotes([note('p', 'First.', 2), note('q', 'Second.', 2)]);
    await tick();
    m.semanticError.value = 'offline';
    await vi.waitFor(() => expect(embedCalls).toHaveLength(1));
    embedCalls.shift()?.release();
    // The second note's request means the first was stored: the error must still show.
    await vi.waitFor(() => expect(embedCalls).toHaveLength(1));
    expect(m.semanticError.value).toBe('offline');
    embedCalls.shift()?.release();
    await vi.waitFor(() => expect(m.semanticError.value).toBeNull());
  });

  it('drops vectors for a revision that was replaced while it was embedded', async () => {
    await m.loadNotes();
    await m.importNotes([note('n', 'First version.', 2)]);
    await tick();
    expect(embedCalls[0]?.texts).toEqual(['First version.']);
    await m.importNotes([note('n', 'Second version.', 3)]);
    embedCalls[0]?.release();
    await tick();
    const current = m.notes.value.find((x) => x.id === 'n');
    expect(current?.text).toBe('Second version.');
    expect(current?.chunks[0]?.vector).toBeUndefined();
    // The replacement is indexed next.
    expect(embedCalls[1]?.texts).toEqual(['Second version.']);
    embedCalls[1]?.release();
    await tick();
    expect(m.notes.value.find((x) => x.id === 'n')?.chunks[0]?.vector).toBeDefined();
    expect((await store.listNotes()).find((x) => x.id === 'n')?.text).toBe('Second version.');
  });
});
