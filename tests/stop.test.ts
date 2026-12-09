import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { describe, expect, it, vi } from 'vitest';

const llm = vi.hoisted(() => ({ generate: vi.fn(), interrupt: vi.fn() }));
const wiki = vi.hoisted(() => ({ release: null as (() => void) | null }));

vi.mock('../src/llm/engine', () => ({
  engine: signal({ kind: 'ready', modelId: 'm', contextLimit: 2048 }),
  loadedModel: signal({ name: 'Test model' }),
  caps: signal(null),
  generate: llm.generate,
  interrupt: llm.interrupt,
}));

vi.mock('../src/onebox/wikipedia', async (orig) => ({
  ...(await orig<typeof import('../src/onebox/wikipedia')>()),
  searchWikipedia: (query: string) =>
    new Promise((resolve) => {
      wiki.release = () => resolve({ tool: 'wikipedia', query, passages: [{ title: 'Telephone', text: 'Bell.', url: 'https://en.wikipedia.org/wiki/Telephone' }] });
    }),
}));

const session = await import('../src/chat/session');

describe('stop', () => {
  it('cancels a reply during its Wikipedia lookup, before generation starts', async () => {
    const sent = session.send('who invented the telephone?');
    await vi.waitFor(() => expect(wiki.release).not.toBeNull());
    expect(session.streaming.value).not.toBeNull();
    session.stop();
    // The composer is free again straight away, without waiting for the lookup.
    await sent;
    expect(session.streaming.value).toBeNull();
    wiki.release?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(llm.generate).not.toHaveBeenCalled();
    const reply = session.active.value?.messages.at(-1);
    expect(reply?.role).toBe('assistant');
    expect(reply?.meta?.interrupted).toBe(true);
    expect(reply?.meta?.error).toBeUndefined();
  });
});
