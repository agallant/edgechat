import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  collections: null as unknown as { value: unknown[] },
  offline: [] as { title: string; text: string; url: string }[],
  offlineCalls: [] as string[],
  skipped: [] as string[],
  duringOffline: null as null | (() => void),
  liveCalls: [] as string[],
}));

vi.mock('../src/llm/engine', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { vi: v } = await import('vitest');
  return { engine: sig({ kind: 'idle' }), loadedModel: sig(null), generate: v.fn(), interrupt: v.fn() };
});

vi.mock('../src/notes/notes', () => ({ notes: signal([]), searchNotes: () => Promise.resolve([]) }));

vi.mock('../src/zim/collections', async () => {
  const { signal: sig } = await import('@preact/signals');
  mocks.collections = sig<unknown[]>([]);
  return {
    collections: mocks.collections,
    searchOffline: (query: string) => {
      mocks.offlineCalls.push(query);
      mocks.duringOffline?.();
      return Promise.resolve({ tool: 'knowledge', query, passages: mocks.offline, from: mocks.offline.map(() => 'Tiny Wikipedia'), skipped: mocks.skipped });
    },
  };
});

vi.mock('../src/onebox/wikipedia', async (orig) => ({
  ...(await orig<typeof import('../src/onebox/wikipedia')>()),
  searchWikipedia: (query: string) => {
    mocks.liveCalls.push(query);
    return Promise.resolve({
      tool: 'wikipedia',
      query,
      passages: [{ title: 'Telephone', text: 'Live text about telephones.', url: 'https://en.wikipedia.org/wiki/Telephone' }],
    });
  },
}));

const session = await import('../src/chat/session');
const { updateSettings, settings } = await import('../src/settings');

const telephone = { title: 'Telephone', text: 'Offline text about telephones.', url: '#knowledge/w1/Telephone' };

beforeEach(() => {
  mocks.collections.value = [];
  mocks.offline = [];
  mocks.offlineCalls = [];
  mocks.skipped = [];
  mocks.duringOffline = null;
  mocks.liveCalls = [];
  updateSettings({ tools: { ...settings.value.tools, wikipedia: true }, offlineLookups: true });
  session.newChat();
});

describe('factual questions with offline collections', () => {
  it('answers from a collection on the device, without asking Wikipedia', async () => {
    mocks.collections.value = [{ id: 'w1' }];
    mocks.offline = [telephone];
    await session.send('who invented the telephone?');
    const reply = session.active.value?.messages.at(-1);
    expect(reply?.content).toContain('Offline text about telephones.');
    expect(reply?.meta?.sources).toEqual([{ title: 'Telephone — Tiny Wikipedia', url: '#knowledge/w1/Telephone' }]);
    expect(reply?.meta?.tool).toBe('knowledge');
    expect(mocks.liveCalls).toEqual([]);
  });

  it('asks live Wikipedia when the collections have nothing, and says so', async () => {
    mocks.collections.value = [{ id: 'w1' }];
    await session.send('who invented the telephone?');
    const reply = session.active.value?.messages.at(-1);
    expect(mocks.offlineCalls).toHaveLength(1);
    expect(mocks.liveCalls).toHaveLength(1);
    expect(reply?.content).toContain('Live text about telephones.');
    expect(reply?.meta?.note).toContain('Nothing in your offline collections');
  });

  it('still looks things up offline with live Wikipedia switched off, and never goes online', async () => {
    updateSettings({ tools: { ...settings.value.tools, wikipedia: false } });
    mocks.collections.value = [{ id: 'w1' }];
    mocks.offline = [telephone];
    await session.send('who invented the telephone?');
    expect(mocks.offlineCalls).toHaveLength(1);
    expect(session.active.value?.messages.at(-1)?.content).toContain('Offline text about telephones.');
    mocks.offline = [];
    await session.send('who was ada lovelace?');
    expect(mocks.liveCalls).toEqual([]);
    // The miss is the collections', not Wikipedia's: nothing was asked online.
    const miss = session.active.value?.messages.at(-1);
    expect(miss?.meta?.tool).toBe('knowledge');
    expect(miss?.content).toContain('Nothing in your offline collections');
  });

  it('doesn’t go online when Wikipedia is switched off during the offline search', async () => {
    mocks.collections.value = [{ id: 'w1' }];
    mocks.duringOffline = () => updateSettings({ tools: { ...settings.value.tools, wikipedia: false } });
    await session.send('who invented the telephone?');
    expect(mocks.liveCalls).toEqual([]);
    expect(session.active.value?.messages.at(-1)?.meta?.tool).toBe('knowledge');
  });

  it('says when a collection couldn’t be read rather than that nothing was there', async () => {
    updateSettings({ tools: { ...settings.value.tools, wikipedia: false } });
    mocks.collections.value = [{ id: 'w1' }, { id: 'w2' }];
    mocks.skipped = ['Broken Wiki'];
    await session.send('who invented the telephone?');
    expect(session.active.value?.messages.at(-1)?.content).toContain('some couldn’t be read: Broken Wiki');
  });

  it('skips the collections when set to live Wikipedia only', async () => {
    updateSettings({ offlineLookups: false });
    mocks.collections.value = [{ id: 'w1' }];
    mocks.offline = [telephone];
    await session.send('who invented the telephone?');
    expect(mocks.offlineCalls).toEqual([]);
    expect(mocks.liveCalls).toHaveLength(1);
    expect(session.active.value?.messages.at(-1)?.content).toContain('Live text about telephones.');
  });

  it('looks nothing up when both are off', async () => {
    updateSettings({ offlineLookups: false, tools: { ...settings.value.tools, wikipedia: false } });
    mocks.collections.value = [{ id: 'w1' }];
    await session.send('who invented the telephone?');
    expect(mocks.offlineCalls).toEqual([]);
    expect(mocks.liveCalls).toEqual([]);
  });

  it('works as before with no collections', async () => {
    await session.send('who invented the telephone?');
    expect(mocks.offlineCalls).toEqual([]);
    expect(mocks.liveCalls).toHaveLength(1);
  });
});
