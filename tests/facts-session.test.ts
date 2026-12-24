import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fact: null as null | (() => Promise<unknown>), liveCalls: [] as string[], notesCalls: [] as string[], wikiDown: false }));

vi.mock('../src/llm/engine', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { vi: v } = await import('vitest');
  return { engine: sig({ kind: 'idle' }), loadedModel: sig(null), generate: v.fn(), interrupt: v.fn() };
});
vi.mock('../src/notes/notes', () => ({
  notes: signal([]),
  searchNotes: (q: string) => {
    mocks.notesCalls.push(q);
    return Promise.resolve([]);
  },
}));
vi.mock('../src/onebox/facts', async (orig) => ({
  ...(await orig<typeof import('../src/onebox/facts')>()),
  getFact: () => mocks.fact!(),
}));
vi.mock('../src/onebox/wikipedia', async (orig) => ({
  ...(await orig<typeof import('../src/onebox/wikipedia')>()),
  searchWikipedia: (query: string) => {
    mocks.liveCalls.push(query);
    if (mocks.wikiDown) return Promise.reject(new Error('You’re offline.'));
    return Promise.resolve({ tool: 'wikipedia', query, passages: [{ title: 'France', text: 'France has about 68 million people.', url: 'https://en.wikipedia.org/wiki/France' }] });
  },
}));

const session = await import('../src/chat/session');
const { NoFact } = await import('../src/onebox/facts');
const { updateSettings, settings } = await import('../src/settings');

beforeEach(() => {
  mocks.liveCalls = [];
  mocks.notesCalls = [];
  mocks.wikiDown = false;
  updateSettings({ tools: { ...settings.value.tools, wikipedia: true, wikidata: true, notes: false }, offlineLookups: false });
  session.newChat();
});

describe('facts from Wikidata in the chat', () => {
  it('answers by itself when Wikidata has the value', async () => {
    mocks.fact = () => Promise.resolve({ tool: 'facts', markdown: 'Population of France: **68.4 million**', card: { label: 'Wikidata · France', headline: '68.4 million' } });
    await session.send('what is the population of France?');
    const reply = session.active.value?.messages.at(-1);
    expect(reply?.meta?.tool).toBe('facts');
    expect(reply?.content).toContain('68.4 million');
    expect(mocks.liveCalls).toEqual([]);
  });

  it('looks the question up as usual when Wikidata has nothing', async () => {
    mocks.fact = () => Promise.reject(new NoFact({ fact: 'population', subject: 'france' }));
    await session.send('what is the population of France?');
    const reply = session.active.value?.messages.at(-1);
    expect(mocks.liveCalls).toEqual(['population of france']);
    expect(reply?.meta?.tool).toBe('wikipedia');
    expect(reply?.meta?.card).toBeUndefined();
  });

  it('says plainly that Wikidata failed when nothing can stand in', async () => {
    updateSettings({ tools: { ...settings.value.tools, wikipedia: false } });
    mocks.fact = () => Promise.reject(new Error('Wikidata is busy right now. Try again in a minute.'));
    await session.send('what is the population of France?');
    expect(session.active.value?.messages.at(-1)?.content).toContain('Wikidata is busy');
  });

  it('keeps Wikidata’s error when the lookup standing in finds nothing either', async () => {
    mocks.fact = () => Promise.reject(new Error('Couldn’t reach Wikidata. Check your connection.'));
    mocks.wikiDown = true;
    await session.send('what is the population of France?');
    const reply = session.active.value?.messages.at(-1);
    expect(mocks.liveCalls).toEqual(['population of france']);
    expect(reply?.content).toContain('Couldn’t reach Wikidata');
    expect(reply?.meta?.tool).toBe('facts');
  });

  it('answers from the lookup when Wikidata can’t be reached but Wikipedia can', async () => {
    mocks.fact = () => Promise.reject(new Error('Couldn’t reach Wikidata. Check your connection.'));
    await session.send('what is the population of France?');
    const reply = session.active.value?.messages.at(-1);
    expect(reply?.meta?.tool).toBe('wikipedia');
    expect(reply?.content).not.toContain('Couldn’t reach Wikidata');
  });

  it('searches the notes after Wikidata declines, as for any lookup', async () => {
    updateSettings({ tools: { ...settings.value.tools, notes: true } });
    mocks.fact = () => Promise.reject(new NoFact({ fact: 'population', subject: 'france' }));
    await session.send('what is the population of France?');
    expect(mocks.notesCalls).toEqual(['what is the population of France?']);
    expect(mocks.liveCalls).toEqual(['population of france']);
  });

  it('answers from Wikidata when the notes have nothing for a question asked of them', async () => {
    updateSettings({ tools: { ...settings.value.tools, notes: true } });
    mocks.fact = () => Promise.resolve({ tool: 'facts', markdown: 'Population of France: **68.4 million**', card: { label: 'Wikidata · France', headline: '68.4 million' } });
    await session.send('notes: what is the population of France?');
    const reply = session.active.value?.messages.at(-1);
    expect(mocks.notesCalls).toEqual(['what is the population of France?']);
    expect(reply?.meta?.tool).toBe('facts');
    expect(reply?.meta?.note).toMatch(/Nothing in your notes/);
    expect(mocks.liveCalls).toEqual([]);
  });
});
