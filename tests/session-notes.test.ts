import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hit } from '../src/notes/search';

const notesMock = vi.hoisted(() => ({ hits: [] as Hit[], searched: [] as string[] }));

// No chat model loaded: replies come straight from the passages.
vi.mock('../src/llm/engine', () => ({
  engine: signal({ kind: 'idle' }),
  loadedModel: signal(null),
  generate: vi.fn(),
  interrupt: vi.fn(),
}));

vi.mock('../src/notes/notes', () => ({
  // Saved notes haven't loaded yet when the question is asked.
  notes: signal([]),
  searchNotes: (query: string) => {
    notesMock.searched.push(query);
    return Promise.resolve(notesMock.hits);
  },
}));

vi.mock('../src/onebox/wikipedia', async (orig) => ({
  ...(await orig<typeof import('../src/onebox/wikipedia')>()),
  searchWikipedia: (query: string) =>
    Promise.resolve({
      tool: 'wikipedia',
      query,
      passages: [{ title: 'Photosynthesis', text: 'Plants make sugar from light.', url: 'https://en.wikipedia.org/wiki/Photosynthesis' }],
    }),
}));

const session = await import('../src/chat/session');

const hit = (noteId: string, title: string, text: string): Hit => ({ noteId, title, text, score: 1 });

beforeEach(() => {
  notesMock.hits = [];
  notesMock.searched = [];
  session.newChat();
});

describe('notes in a chat', () => {
  it('searches notes that are still loading, and says when none matched before Wikipedia answers', async () => {
    await session.send('What is photosynthesis according to my notes?');
    expect(notesMock.searched).toHaveLength(1);
    const reply = session.active.value?.messages.at(-1);
    expect(reply?.content).toContain('Plants make sugar from light.');
    expect(reply?.meta?.tool).toBe('wikipedia');
    expect(reply?.meta?.note).toContain('Nothing in your notes matched this question.');
  });

  it('lists one source per passage, so citation numbers line up', async () => {
    notesMock.hits = [
      hit('a', 'Launch plan', 'Launch is on May 4.'),
      hit('a', 'Launch plan', 'The venue is Hall B.'),
      hit('b', 'Budget', 'Budget is 3.5 million.'),
    ];
    await session.send('when is the launch?');
    const sources = session.active.value?.messages.at(-1)?.meta?.sources ?? [];
    expect(sources.map((s) => s.title)).toEqual(['Launch plan', 'Launch plan', 'Budget']);
  });
});
