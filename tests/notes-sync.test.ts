import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

// No search model: notes stay unindexed, which these tests don't need.
vi.mock('../src/llm/engine', () => ({ embed: () => Promise.reject(new Error('no model')) }));

/** While set, a tab's reads of the stored notes wait for it after reading, so a test can act in between. */
const gate: { open?: Promise<void> } = {};
vi.mock('../src/notes/store', async (original) => {
  const real = await original<typeof import('../src/notes/store')>();
  const held = async <T>(read: Promise<T>): Promise<T> => {
    const value = await read;
    await gate.open;
    return value;
  };
  return { ...real, listNotes: () => held(real.listNotes()), getNote: (id: string) => held(real.getNote(id)) };
});
/** Hold reads until the returned function is called. */
function hold(): () => void {
  let release = () => {};
  gate.open = new Promise<void>((r) => (release = r));
  return () => {
    gate.open = undefined;
    release();
  };
}

type NotesModule = typeof import('../src/notes/notes');

/** A fresh copy of the notes module, as a second tab would have. */
async function tab(): Promise<NotesModule> {
  vi.resetModules();
  const m = await import('../src/notes/notes');
  await m.loadNotes();
  return m;
}

const settle = () => new Promise((r) => setTimeout(r, 50));
const titles = (m: NotesModule) => m.notes.value.map((n) => n.title).sort();

describe('notes in two tabs', () => {
  it('shows a note saved, deleted or cleared in one tab in the other', async () => {
    const a = await tab();
    const b = await tab();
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
    await (await tab()).removeAllNotes();
    const a = await tab();
    const b = await tab();
    b.addNote('Old', 'From before the clear.');
    await settle();
    const release = hold();
    await b.removeAllNotes();
    await settle();
    // Tab A has read the empty store and waits; a note added now must survive the clear landing.
    a.addNote('New', 'Written during the clear.');
    release();
    await settle();
    expect(titles(a)).toEqual(['New']);
  });

  it('doesn’t bring back a note deleted here while another tab’s save of it is being read', async () => {
    await (await tab()).removeAllNotes();
    const a = await tab();
    const b = await tab();
    const release = hold();
    const note = b.addNote('Draft', 'Saved in tab B.')!;
    await settle();
    // Tab A has read the note and waits; deleting it here now must stick.
    await a.removeNote(note.id);
    release();
    await settle();
    expect(titles(a)).toEqual([]);
    // A save that starts after the delete still shows.
    b.addNote('Later', 'Saved after the delete.');
    await settle();
    expect(titles(a)).toEqual(['Later']);
  });
});
