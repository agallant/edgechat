import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

// No search model: notes stay unindexed, which these tests don't need.
vi.mock('../src/llm/engine', () => ({ embed: () => Promise.reject(new Error('no model')) }));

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
});
