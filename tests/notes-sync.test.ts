import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

/** The search model: none by default, so notes stay unindexed; a test may set one. */
const model: { embed?: (texts: string[]) => Promise<number[][]> } = {};
vi.mock('../src/llm/engine', () => ({
  embed: (_model: string, texts: string[]) => model.embed?.(texts) ?? Promise.reject(new Error('no model')),
}));

/**
 * One tab's control over its stored notes. While `open` is set, the tab's reads wait for it after
 * reading, so a test can act in between; `reached` hears when a read gets there. With `refuse`
 * set, deletes fail as a browser that refuses them would.
 */
/** Which read of the stored notes: all of them, or one. */
type Read = 'list' | 'get';
interface Gate {
  open?: Promise<void>;
  reached?: (read: Read) => void;
  refuse?: boolean;
  /** Saves fail (an index write still goes through). */
  refuseSaves?: boolean;
  /** Saves wait for this first. */
  saveWait?: Promise<void>;
}
/** A store module for one tab, its reads and deletes going through that tab's gate. */
const gatedStore = (gate: Gate) => async (original: () => Promise<typeof import('../src/notes/store')>) => {
  const real = await original();
  const held = async <T>(read: Promise<T>, kind: Read): Promise<T> => {
    const value = await read;
    gate.reached?.(kind);
    await gate.open;
    return value;
  };
  const refused = () => Promise.reject(new Error('refused'));
  return {
    ...real,
    listNotes: () => held(real.listNotes(), 'list'),
    getNote: (id: string) => held(real.getNote(id), 'get'),
    saveNote: async (note: Parameters<typeof real.saveNote>[0]) => {
      await gate.saveWait;
      return gate.refuseSaves ? refused() : real.saveNote(note);
    },
    deleteNote: (id: string) => (gate.refuse ? refused() : real.deleteNote(id)),
    clearNotes: () => (gate.refuse ? refused() : real.clearNotes()),
  };
};
/**
 * Hold a tab's reads until `release` is called; `reached` settles once a read of that kind (any,
 * if not given) is waiting.
 */
function hold(gate: Gate, kind?: Read): { release: () => void; reached: Promise<void> } {
  let release = () => {};
  gate.open = new Promise<void>((r) => (release = r));
  const reached = new Promise<void>((r) => (gate.reached = (read) => (!kind || read === kind) && r()));
  return {
    reached,
    release: () => {
      gate.open = undefined;
      gate.reached = undefined;
      release();
    },
  };
}

type NotesModule = typeof import('../src/notes/notes');

/** A fresh copy of the notes module, as a second tab would have, and the gate on its store. */
async function tab(): Promise<[NotesModule, Gate]> {
  const gate: Gate = {};
  vi.resetModules();
  vi.doMock('../src/notes/store', gatedStore(gate));
  const m = await import('../src/notes/notes');
  await m.loadNotes();
  return [m, gate];
}

/** No notes stored, from an earlier test. */
const clearAll = async () => (await tab())[0].removeAllNotes();

const settle = () => new Promise((r) => setTimeout(r, 50));
const titles = (m: NotesModule) => m.notes.value.map((n) => n.title).sort();
const texts = (m: NotesModule) => m.notes.value.map((n) => n.text).sort();

/** Let tab A index its notes with a search model, then check the stored note: this text, indexed. */
async function indexedVersion(m: NotesModule, id: string, text: string): Promise<void> {
  model.embed = (texts) => Promise.resolve(texts.map(() => [1, 0]));
  try {
    await m.indexPending();
    await settle();
    const stored = await (await import('../src/notes/store')).getNote(id);
    expect(stored?.text).toBe(text);
    expect(stored?.chunks.every((c) => c.vector)).toBe(true);
  } finally {
    model.embed = undefined;
  }
}

describe('notes in two tabs', () => {
  it('shows a note saved, deleted or cleared in one tab in the other', async () => {
    await clearAll();
    const [a] = await tab();
    const [b] = await tab();
    const note = a.addNote('Trip', 'Flight on Friday at 9.')!;
    await settle();
    expect(titles(b)).toEqual(['Trip']);
    b.addNote('Budget', 'About 3.5 million.');
    await settle();
    expect(titles(a)).toEqual(['Budget', 'Trip']);
    await a.removeNote(note.id);
    await settle();
    expect(titles(b)).toEqual(['Budget']);
    await b.removeAllNotes();
    await settle();
    expect(titles(a)).toEqual([]);
  });

  it('keeps a note added here while another tab’s clear is being read', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    b.addNote('Old', 'From before the clear.');
    await settle();
    const { release, reached } = hold(ga, 'list');
    await b.removeAllNotes();
    // Tab A has read the empty store and waits; a note added now must survive the clear landing.
    await reached;
    a.addNote('New', 'Written during the clear.');
    release();
    await settle();
    expect(titles(a)).toEqual(['New']);
  });

  it('doesn’t bring back a note deleted here while another tab’s save of it is being read', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    const { release, reached } = hold(ga, 'get');
    const note = b.addNote('Draft', 'Saved in tab B.')!;
    // Tab A has read the note and waits; deleting it here now must stick.
    await reached;
    await a.removeNote(note.id);
    release();
    await settle();
    expect(titles(a)).toEqual([]);
    // A save that starts after the delete still shows: of another note, and of the same one.
    b.addNote('Later', 'Saved after the delete.');
    await b.importNotes([{ id: note.id, title: 'Draft', text: 'Saved again.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }]);
    await settle();
    expect(titles(a)).toEqual(['Draft', 'Later']);
    expect(texts(a)).toContain('Saved again.');
  });

  it('shows another tab’s newer save when a delete here fails', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    const note = b.addNote('Draft', 'First version.')!;
    await settle();
    expect(texts(a)).toEqual(['First version.']);
    const { release, reached } = hold(ga, 'get');
    await b.importNotes([{ id: note.id, title: 'Draft', text: 'Second version.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }]);
    await reached;
    // The delete fails while tab A's read of the second version waits: that version comes back.
    ga.refuse = true;
    const removing = a.removeNote(note.id);
    release();
    await removing;
    await settle();
    expect(a.notesError.value).toMatch(/Couldn't delete/);
    expect(texts(a)).toEqual(['Second version.']);
    // Once indexing has run, the stored note is still the second version, now with its vectors.
    await indexedVersion(a, note.id, 'Second version.');
  });

  it('shows another tab’s newer saves when a clear here fails', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    const note = b.addNote('Draft', 'First version.')!;
    b.addNote('Other', 'Untouched.');
    await settle();
    const { release, reached } = hold(ga, 'get');
    await b.importNotes([{ id: note.id, title: 'Draft', text: 'Second version.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }]);
    await reached;
    ga.refuse = true;
    const clearing = a.removeAllNotes();
    release();
    await clearing;
    await settle();
    expect(texts(a)).toEqual(['Second version.', 'Untouched.']);
    await indexedVersion(a, note.id, 'Second version.');
  });

  it('never indexes an older revision over a later one another tab stored', async () => {
    await clearAll();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      const [a] = await tab();
      const note = a.addNote('Draft', 'First version.')!;
      await settle();
      // While tab A embeds the first version, the second is stored without tab A hearing of it
      // (as when its delete failed and the stored copy couldn't be read back).
      const store = await import('../src/notes/store');
      await store.saveNote({ ...note, text: 'Second version.', updatedAt: note.updatedAt + 1, chunks: [{ text: 'Second version.' }] });
      finish();
      await settle();
      expect((await store.getNote(note.id))?.text).toBe('Second version.');
      expect(texts(a)).toEqual(['Second version.']);
    } finally {
      model.embed = undefined;
    }
  });

  it('doesn’t bring back a note another tab deleted while a failed delete here reads it back', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    const note = b.addNote('Draft', 'Saved in tab B.')!;
    await settle();
    const { release, reached } = hold(ga, 'get');
    ga.refuse = true;
    const removing = a.removeNote(note.id);
    // Tab A's delete has failed and its read of the stored copy waits; tab B deletes it now.
    await reached;
    await b.removeNote(note.id);
    await settle();
    release();
    await removing;
    await settle();
    expect(titles(a)).toEqual([]);
    // A later save of the same note still shows.
    await b.importNotes([{ id: note.id, title: 'Draft', text: 'Saved again.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }]);
    await settle();
    expect(texts(a)).toEqual(['Saved again.']);
  });

  it('doesn’t bring back notes another tab cleared while a failed clear here reads them back', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    const note = b.addNote('Draft', 'Saved in tab B.')!;
    await settle();
    const { release, reached } = hold(ga, 'list');
    ga.refuse = true;
    const clearing = a.removeAllNotes();
    await reached;
    await b.removeAllNotes();
    await settle();
    release();
    await clearing;
    await settle();
    expect(titles(a)).toEqual([]);
    // A later save of the same note still shows.
    await b.importNotes([{ id: note.id, title: 'Draft', text: 'Saved again.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }]);
    await settle();
    expect(texts(a)).toEqual(['Saved again.']);
  });

  it('never brings back a note another tab deleted while it was being indexed', async () => {
    await clearAll();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      const [a] = await tab();
      const note = a.addNote('Draft', 'Indexed here.')!;
      await settle();
      // Deleted in storage before tab A hears of it; then A's embedding finishes.
      const store = await import('../src/notes/store');
      await store.deleteNote(note.id);
      finish();
      await settle();
      expect(await store.getNote(note.id)).toBeUndefined();
      expect(titles(a)).toEqual([]);
    } finally {
      model.embed = undefined;
    }
  });

  it('never keeps a note through another tab’s clear because indexing finished while it was read', async () => {
    await clearAll();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      const [a, ga] = await tab();
      const [b] = await tab();
      a.addNote('Draft', 'Indexed here.');
      await settle();
      const { release, reached } = hold(ga, 'list');
      await b.removeAllNotes();
      // Tab A has read the cleared store and waits; its embedding finishes now.
      await reached;
      finish();
      await settle();
      release();
      await settle();
      expect(titles(a)).toEqual([]);
      expect(await (await import('../src/notes/store')).listNotes()).toEqual([]);
    } finally {
      model.embed = undefined;
    }
  });

  it('never brings back a deleted note whose last save here failed, once it is indexed', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const note = a.addNote('Draft', 'First version.')!;
    await settle();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      // The note is stored; a replacement here fails to save, and is being indexed.
      ga.refuseSaves = true;
      await expect(a.importNotes([{ id: note.id, title: 'Draft', text: 'Second version.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }])).rejects.toThrow();
      ga.refuseSaves = false;
      void a.indexPending();
      await settle();
      // Another tab deletes it before tab A hears; then A's embedding finishes.
      const store = await import('../src/notes/store');
      await store.deleteNote(note.id);
      finish();
      await settle();
      expect(await store.getNote(note.id)).toBeUndefined();
      expect(titles(a)).toEqual([]);
    } finally {
      model.embed = undefined;
    }
  });

  it('still stores a note that never saved, once it is indexed', async () => {
    await clearAll();
    const [a, ga] = await tab();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      ga.refuseSaves = true;
      const note = a.addNote('Draft', 'Never saved.')!;
      await settle();
      ga.refuseSaves = false;
      finish();
      await settle();
      expect((await (await import('../src/notes/store')).getNote(note.id))?.text).toBe('Never saved.');
      expect(titles(a)).toEqual(['Draft']);
    } finally {
      model.embed = undefined;
    }
  });

  it('keeps a new note whose first save fails after it was indexed', async () => {
    await clearAll();
    const [a, ga] = await tab();
    let saveDone = () => {};
    ga.saveWait = new Promise((r) => (saveDone = r));
    ga.refuseSaves = true;
    model.embed = (texts) => Promise.resolve(texts.map(() => [1, 0]));
    try {
      // Indexing finishes while the first save is still pending; then that save fails.
      const note = a.addNote('Draft', 'Only here.')!;
      await settle();
      saveDone();
      await settle();
      await a.indexPending();
      expect(texts(a)).toEqual(['Only here.']);
      expect((await a.exportNotes())?.map((n) => n.id)).toEqual([note.id]);
      expect((await (await import('../src/notes/store')).getNote(note.id))?.text).toBe('Only here.');
    } finally {
      model.embed = undefined;
      ga.saveWait = undefined;
      ga.refuseSaves = false;
    }
  });

  it('keeps a later revision saved here when another tab’s delete of the earlier one is heard after it', async () => {
    await clearAll();
    const [a] = await tab();
    const [b] = await tab();
    const note = a.addNote('Draft', 'First version.')!;
    await settle();
    expect(texts(b)).toEqual(['First version.']);
    // Tab A deletes the note; before tab B hears of it, B saves a later revision.
    await a.removeNote(note.id);
    void b.importNotes([{ id: note.id, title: 'Draft', text: 'Second version.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }]);
    await settle();
    expect(texts(b)).toEqual(['Second version.']);
    expect((await (await import('../src/notes/store')).getNote(note.id))?.text).toBe('Second version.');
    expect(texts(a)).toEqual(['Second version.']);
  });

  it('never brings back a note saved during another tab’s clear read and deleted before it is indexed', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      const { release, reached } = hold(ga, 'list');
      await b.removeAllNotes();
      // Tab A has read the empty store and waits; a note saved now is stored after the clear.
      await reached;
      const note = a.addNote('New', 'Written during the clear.')!;
      await settle();
      release();
      await settle();
      expect(titles(a)).toEqual(['New']);
      // Another tab deletes it before A hears; then A's embedding finishes.
      const store = await import('../src/notes/store');
      await store.deleteNote(note.id);
      finish();
      await a.indexPending();
      expect(await store.getNote(note.id)).toBeUndefined();
    } finally {
      model.embed = undefined;
    }
  });

  it('doesn’t write back over a later stored revision when an older delete is heard late', async () => {
    await clearAll();
    const [b] = await tab();
    const note = b.addNote('Draft', 'First version.')!;
    await settle();
    const rev2 = { id: note.id, title: 'Draft', text: 'Second version.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 };
    await b.importNotes([rev2]);
    await settle();
    // A third tab stores revision 3 that tab B hasn't heard of; then B hears of an old delete of
    // revision 1.
    const store = await import('../src/notes/store');
    await store.saveNote({ ...(await store.getNote(note.id))!, text: 'Third version.', updatedAt: note.updatedAt + 2 });
    const channel = new BroadcastChannel('edgechat-notes');
    channel.postMessage({ type: 'removed', id: note.id, updatedAt: note.updatedAt });
    channel.close();
    await settle();
    expect((await store.getNote(note.id))?.text).toBe('Third version.');
    expect(texts(b)).toEqual(['Third version.']);
  });

  it('records a later stored copy it adopts while indexing as stored', async () => {
    await clearAll();
    const [a, ga] = await tab();
    // The note's save here fails, so this tab hasn't seen it stored.
    ga.refuseSaves = true;
    const note = a.addNote('Draft', 'First version.')!;
    await settle();
    ga.refuseSaves = false;
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      void a.indexPending();
      await settle();
      // Another tab stores a later, unindexed revision; A's index write adopts it.
      const store = await import('../src/notes/store');
      await store.saveNote({ ...note, text: 'Second version.', updatedAt: note.updatedAt + 1 });
      finish();
      await settle();
      expect(texts(a)).toEqual(['Second version.']);
      // A is now embedding the adopted copy. It's deleted before A hears; indexing it mustn't
      // bring it back.
      await store.deleteNote(note.id);
      finish();
      await a.indexPending();
      expect(await store.getNote(note.id)).toBeUndefined();
    } finally {
      model.embed = undefined;
    }
  });

  it('keeps a replacement whose save failed during another tab’s clear read', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    const note = a.addNote('Draft', 'First version.')!;
    await settle();
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      void a.indexPending();
      await settle();
      // While A embeds the stored note, tab B clears; during A's read of that, A's replacement
      // fails to save.
      const { release, reached } = hold(ga, 'list');
      await b.removeAllNotes();
      await reached;
      ga.refuseSaves = true;
      await expect(a.importNotes([{ id: note.id, title: 'Draft', text: 'Second version.', createdAt: note.createdAt, updatedAt: note.updatedAt + 1 }])).rejects.toThrow();
      ga.refuseSaves = false;
      release();
      await settle();
      finish(); // the first revision: stale, so the replacement is embedded next
      await settle();
      finish();
      await a.indexPending();
      expect(texts(a)).toEqual(['Second version.']);
      expect((await a.exportNotes())?.map((n) => n.text)).toEqual(['Second version.']);
    } finally {
      model.embed = undefined;
      ga.refuseSaves = false;
    }
  });

  it('lets another tab’s clear remove a stored copy adopted in place of a failed save', async () => {
    await clearAll();
    const [a, ga] = await tab();
    const [b] = await tab();
    ga.refuseSaves = true;
    const note = a.addNote('Draft', 'First version.')!;
    await settle();
    ga.refuseSaves = false;
    let finish = () => {};
    model.embed = (texts) => new Promise((r) => (finish = () => r(texts.map(() => [1, 0]))));
    try {
      void a.indexPending();
      await settle();
      // Another tab stores a later revision, which A's index write adopts.
      const store = await import('../src/notes/store');
      await store.saveNote({ ...note, text: 'Second version.', updatedAt: note.updatedAt + 1 });
      finish();
      await settle();
      expect(texts(a)).toEqual(['Second version.']);
      // While A embeds the adopted copy, tab B clears.
      await b.removeAllNotes();
      await settle();
      finish();
      await a.indexPending();
      expect(await store.getNote(note.id)).toBeUndefined();
      expect(titles(a)).toEqual([]);
    } finally {
      model.embed = undefined;
    }
  });
});
