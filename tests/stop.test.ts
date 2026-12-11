import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { describe, expect, it, vi } from 'vitest';

const llm = vi.hoisted(() => ({ generate: vi.fn(), interrupt: vi.fn() }));
const wiki = vi.hoisted(() => ({ release: null as (() => void) | null }));
// The reply's lock can be held back, to stand for a slow Web Locks grant.
const lockGate = vi.hoisted(() => ({ hold: false, grant: null as (() => void) | null }));

vi.mock('../src/chat/draft', async (orig) => {
  const real = await orig<typeof import('../src/chat/draft')>();
  return {
    ...real,
    holdReplyLock: (id: string) => {
      if (!lockGate.hold) return real.holdReplyLock(id);
      const ready = new Promise<void>((r) => (lockGate.grant = r));
      return { ready, release: () => undefined };
    },
  };
});

const engineState = vi.hoisted(() => ({ ready: { kind: 'ready', modelId: 'm', backend: 'wasm', contextLimit: 2048 } }));

vi.mock('../src/llm/engine', () => ({
  engine: signal(engineState.ready),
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
const { engine } = await import('../src/llm/engine');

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

  it('does not start generating when Stop comes while the reply waits for its lock', async () => {
    llm.generate.mockClear();
    lockGate.hold = true;
    const sent = session.send('tell me a story');
    await vi.waitFor(() => expect(session.streaming.value?.message.meta?.model).toBe('Test model'));
    session.stop();
    lockGate.grant?.();
    await sent;
    await new Promise((r) => setTimeout(r, 0));
    expect(llm.generate).not.toHaveBeenCalled();
    expect(session.active.value?.messages.at(-1)?.meta?.interrupted).toBe(true);
    lockGate.hold = false;
    lockGate.grant = null;
  });

  it('does not run on a different model picked while the reply waited', async () => {
    llm.generate.mockClear();
    lockGate.hold = true;
    const sent = session.send('tell me another story');
    // Waiting on the draft write, with the model already named in it.
    await vi.waitFor(() => expect(session.streaming.value?.message.meta?.model).toBe('Test model'));
    (engine as unknown as { value: unknown }).value = { ...engineState.ready, modelId: 'other' };
    lockGate.grant?.();
    await sent;
    expect(llm.generate).not.toHaveBeenCalled();
    expect(session.active.value?.messages.at(-1)?.meta?.error).toBe(session.MODEL_CHANGED);
    lockGate.hold = false;
    lockGate.grant = null;
    (engine as unknown as { value: unknown }).value = engineState.ready;
  });
});
