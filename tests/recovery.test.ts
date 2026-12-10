import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../src/chat/store';

const llm = vi.hoisted(() => ({ generate: vi.fn(), interrupt: vi.fn() }));

vi.mock('../src/llm/engine', () => ({
  engine: signal({ kind: 'ready', modelId: 'm', contextLimit: 2048 }),
  loadedModel: signal({ name: 'Test model' }),
  caps: signal(null),
  generate: llm.generate,
  interrupt: llm.interrupt,
}));

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.items.set(k, v);
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
  get length() {
    return this.items.size;
  }
  key(i: number) {
    return [...this.items.keys()][i] ?? null;
  }
}

/** Enough of the Web Locks API for one page: exclusive locks, ifAvailable, release on return. */
class FakeLocks {
  private held = new Set<string>();
  private waiting = new Map<string, (() => void)[]>();
  async request(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const opts = (b ? a : {}) as { ifAvailable?: boolean };
    const cb = (b ?? a) as (lock: { name: string } | null) => unknown;
    if (this.held.has(name)) {
      if (opts.ifAvailable) return cb(null);
      await new Promise<void>((r) => {
        const q = this.waiting.get(name) ?? [];
        q.push(r);
        this.waiting.set(name, q);
      });
    }
    this.held.add(name);
    try {
      return await cb({ name });
    } finally {
      this.held.delete(name);
      this.waiting.get(name)?.shift()?.();
    }
  }
}

const KEY = (messageId: string) => `edgechat:reply-draft:${messageId}`;
const storage = () => (globalThis as unknown as { localStorage: MemoryStorage }).localStorage;

beforeEach(async () => {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
  vi.resetModules();
  llm.generate.mockReset();
  const { clearConversations } = await import('../src/chat/store');
  await clearConversations();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function convo(id: string): Conversation {
  return {
    id,
    title: 'Telephone',
    createdAt: 1,
    updatedAt: 1,
    messages: [{ id: 'u1', role: 'user', content: 'who invented the telephone?', createdAt: 1 }],
  };
}

const draft = (conversationId: string, messageId: string, content: string) =>
  JSON.stringify({
    conversationId,
    savedAt: 5,
    message: { id: messageId, role: 'assistant', content, createdAt: 2, meta: { model: 'Test model', tool: 'wikipedia' } },
  });

/**
 * How long to wait for a streaming reply's draft. It's written at most once a second, so the
 * first word can take up to a second to land (an earlier update, such as the empty reply, may
 * have used that second's write): more than `vi.waitFor`'s own 1 s.
 */
const DRAFT_WAIT = { timeout: 3000 };

describe('reply recovery', () => {
  it('keeps the streaming reply on the device while it is written', async () => {
    let push: ((s: string) => void) | null = null;
    let done: (() => void) | null = null;
    llm.generate.mockImplementation(
      (_t: unknown, _o: unknown, onToken: (s: string) => void) =>
        new Promise((resolve) => {
          push = onToken;
          done = () => resolve({ text: 'Alexander Graham Bell.', tokens: 5, seconds: 1, interrupted: false });
        }),
    );
    const session = await import('../src/chat/session');
    await session.loadConversations();
    const sent = session.send('tell me a story');
    await vi.waitFor(() => expect(push).not.toBeNull());
    push!('Alexander');
    const { draftIds, readDraft } = await import('../src/chat/draft');
    await vi.waitFor(() => expect(readDraft(draftIds()[0]!)?.message.content).toBe('Alexander'), DRAFT_WAIT);
    done!();
    await sent;
    // Gone once the finished reply is stored with its chat.
    await vi.waitFor(() => expect(draftIds()).toEqual([]));
    expect(session.active.value?.messages.at(-1)?.content).toBe('Alexander Graham Bell.');
  });

  it('puts back a reply cut off by a crash, marked as such', async () => {
    const { saveConversation, listConversations } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    const reply = session.conversations.value[0]?.messages.at(-1);
    expect(reply?.id).toBe('a1');
    expect(reply?.content).toBe('The telephone was');
    expect(reply?.meta?.interrupted).toBe(true);
    expect(reply?.meta?.note).toBe(`${session.CUT_OFF} ${session.SHORTER}`);
    expect(reply?.meta?.tool).toBe('wikipedia');
    await vi.waitFor(() => expect(storage().getItem(KEY('a1'))).toBeNull());
    // Stored, so it's there after the next reload too.
    expect((await listConversations())[0]?.messages.at(-1)?.id).toBe('a1');
  });

  it('opens the chat whose reply was cut off', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    await saveConversation({ ...convo('c2'), updatedAt: 9 });
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    expect(session.activeId.value).toBe('c1');
  });

  it('leaves the chat the person opened meanwhile, and opens none for a reply already saved', async () => {
    const { saveConversation } = await import('../src/chat/store');
    const c = convo('c1');
    c.messages.push({ id: 'a1', role: 'assistant', content: 'Bell.', createdAt: 2 });
    await saveConversation(c);
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'Be'));
    let session = await import('../src/chat/session');
    await session.loadConversations();
    expect(session.activeId.value).toBeNull();

    vi.resetModules();
    await saveConversation(convo('c2'));
    storage().setItem(KEY('a2'), draft('c2', 'a2', 'The telephone was'));
    session = await import('../src/chat/session');
    session.activeId.value = 'c1';
    await session.loadConversations();
    expect(session.activeId.value).toBe('c1');
  });

  it('keeps the new chat the person started while recovery ran', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    const session = await import('../src/chat/session');
    const loading = session.loadConversations();
    session.newChat();
    await loading;
    expect(session.activeId.value).toBeNull();
    expect(session.conversations.value[0]?.messages.at(-1)?.meta?.interrupted).toBe(true);
  });

  it('gives the model shorter prompts after a crash, once per cut-off reply', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    const session = await import('../src/chat/session');
    const budget = await import('../src/llm/budget');
    await session.loadConversations();
    expect(budget.budgetScale('Test model')).toBe(0.75);
    // Recovered again later (say its save failed): not counted twice.
    storage().setItem(KEY('a2'), JSON.stringify({ ...JSON.parse(draft('c1', 'a2', 'x')), notACrash: true }));
    vi.resetModules();
    const again = await import('../src/chat/session');
    await again.loadConversations();
    expect(budget.budgetScale('Test model')).toBe(0.75);
    expect(again.conversations.value[0]?.messages.at(-1)?.meta?.note).toBe(again.CUT_OFF);
  });

  it('does not count a reply cut off by the page closing', async () => {
    let push: ((s: string) => void) | null = null;
    llm.generate.mockImplementation(
      (_t: unknown, _o: unknown, onToken: (s: string) => void) =>
        new Promise(() => {
          push = onToken;
        }),
    );
    const page = new EventTarget();
    vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    void session.send('tell me a story');
    await vi.waitFor(() => expect(push).not.toBeNull());
    push!('Once');
    const { draftIds, readDraft } = await import('../src/chat/draft');
    await vi.waitFor(() => expect(readDraft(draftIds()[0]!)?.message.content).toBe('Once'), DRAFT_WAIT);
    page.dispatchEvent(new Event('pagehide'));
    expect(readDraft(draftIds()[0]!)?.notACrash).toBe(true);
  });

  it('recovers a reply that crashed before writing anything, so the attempt shows', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', ''));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    const reply = session.conversations.value[0]?.messages.at(-1);
    expect(reply?.role).toBe('assistant');
    expect(reply?.meta?.note).toBe(`${session.CUT_OFF} ${session.SHORTER}`);
    // An empty reply isn't sent back to the model.
    expect(session.toTurns('', session.conversations.value[0]!.messages)).toHaveLength(1);
  });

  it('does not add a reply twice when it was saved just before the page closed', async () => {
    const { saveConversation } = await import('../src/chat/store');
    const c = convo('c1');
    c.messages.push({ id: 'a1', role: 'assistant', content: 'Bell.', createdAt: 2 });
    await saveConversation(c);
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'Be'));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    expect(session.conversations.value[0]?.messages).toHaveLength(2);
    expect(session.conversations.value[0]?.messages[1]?.content).toBe('Bell.');
    expect(storage().getItem(KEY('a1'))).toBeNull();
    // The reply was stored after all: nothing was cut off, so the prompt size stays.
    expect((await import('../src/llm/budget')).budgetScale('Test model')).toBe(1);
  });

  it('drops a draft whose chat was deleted', async () => {
    storage().setItem(KEY('a1'), draft('gone', 'a1', 'text'));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    expect(session.conversations.value).toHaveLength(0);
    expect(storage().getItem(KEY('a1'))).toBeNull();
    expect((await import('../src/llm/budget')).budgetScale('Test model')).toBe(1);
  });

  it('writes the model to the draft before the prompt is read', async () => {
    let atStart: unknown = 'not called';
    const { draftIds, readDraft } = await import('../src/chat/draft');
    llm.generate.mockImplementation(async () => {
      atStart = readDraft(draftIds()[0] ?? '')?.message.meta?.model;
      return { text: 'Hi.', tokens: 1, seconds: 1, interrupted: false };
    });
    const session = await import('../src/chat/session');
    await session.loadConversations();
    await session.send('tell me a story');
    expect(atStart).toBe('Test model');
  });

  it('marks a finished reply as not cut off while it waits to be stored', async () => {
    const { DraftWriter, draftIds, readDraft } = await import('../src/chat/draft');
    const w = new DraftWriter('c1', 1000);
    const msg = { id: 'a1', role: 'assistant' as const, content: 'Part', createdAt: 2, meta: { model: 'Test model' } };
    w.update(msg);
    w.finish({ ...msg, content: 'Partly done.' });
    expect(readDraft(draftIds()[0]!)).toMatchObject({ notACrash: true, complete: true, message: { content: 'Partly done.' } });
    // A writer that never wrote leaves nothing behind.
    new DraftWriter('c2', 1000).finish({ ...msg, id: 'a2' });
    expect(draftIds()).toEqual(['a1']);
  });

  it('puts back a finished reply whose chat failed to save as it was, not as cut off', async () => {
    const { saveConversation } = await import('../src/chat/store');
    const { writeDraft } = await import('../src/chat/draft');
    await saveConversation(convo('c1'));
    writeDraft('c1', { id: 'a1', role: 'assistant', content: 'All done.', createdAt: 2, meta: { model: 'Test model' } }, { complete: true });
    const session = await import('../src/chat/session');
    await session.loadConversations();
    const reply = session.conversations.value[0]?.messages.at(-1);
    expect(reply?.content).toBe('All done.');
    expect(reply?.meta?.interrupted).toBeUndefined();
    expect(reply?.meta?.note).toBeUndefined();
    const { budgetScale } = await import('../src/llm/budget');
    expect(budgetScale('Test model')).toBe(1);
  });

  it('ignores a malformed draft', async () => {
    storage().setItem(KEY('a1'), '{"conversationId":1}');
    const session = await import('../src/chat/session');
    await expect(session.loadConversations()).resolves.toBeUndefined();
    expect(session.conversations.value).toHaveLength(0);
  });

  it('restores the latest copy of the draft, written after the page started', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The'));
    const session = await import('../src/chat/session');
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was invented'));
    await session.loadConversations();
    expect(session.conversations.value[0]?.messages.at(-1)?.content).toBe('The telephone was invented');
  });

  it('leaves alone a reply another tab is still writing', async () => {
    const locks = new FakeLocks();
    vi.stubGlobal('navigator', { locks });
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone'));
    let release = () => undefined as void;
    void locks.request('edgechat-reply:a1', () => new Promise<void>((r) => (release = r)));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    expect(session.conversations.value[0]?.messages).toHaveLength(1);
    expect(storage().getItem(KEY('a1'))).not.toBeNull();
    release();
  });

  it('does not bring back a chat deleted in this tab before its reply is recovered', async () => {
    const { saveConversation, listConversations } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone'));
    const session = await import('../src/chat/session');
    await session.removeConversation('c1');
    await session.loadConversations();
    expect(session.conversations.value).toHaveLength(0);
    expect(await listConversations()).toHaveLength(0);
    expect(storage().getItem(KEY('a1'))).toBeNull();
  });

  it('shows a recovered reply and warns when storage refuses it, keeping the draft for next time', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    vi.doMock('../src/chat/store', async (original) => ({
      ...(await original<typeof import('../src/chat/store')>()),
      appendMessage: () => Promise.reject(new Error('quota')),
      saveConversation: () => Promise.reject(new Error('quota')),
    }));
    try {
      const session = await import('../src/chat/session');
      await session.loadConversations();
      expect(session.conversations.value[0]?.messages.at(-1)?.id).toBe('a1');
      await vi.waitFor(() => expect(session.saveError.value).not.toBeNull());
      expect(storage().getItem(KEY('a1'))).not.toBeNull();
    } finally {
      vi.doUnmock('../src/chat/store');
    }
  });

  it('puts the reply back into the newer copy in memory, in order, when this tab changed the chat', async () => {
    const { saveConversation, listConversations } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    const session = await import('../src/chat/session');
    // A newer copy of the chat, saved by this tab before the stored chats were read.
    const newer = convo('c1');
    newer.messages.push({ id: 'u2', role: 'user', content: 'and the radio?', createdAt: 10 });
    session.upsert({ ...newer, updatedAt: 10 });
    await session.loadConversations();
    await vi.waitFor(() => expect(storage().getItem(KEY('a1'))).toBeNull());
    expect(session.conversations.value[0]?.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
    expect((await listConversations())[0]?.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
  });

  it('keeps the finished reply this tab holds rather than the older draft', async () => {
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The tele'));
    const session = await import('../src/chat/session');
    const full = convo('c1');
    full.messages.push({ id: 'a1', role: 'assistant', content: 'The telephone was invented by Bell.', createdAt: 2 });
    session.upsert(full);
    await session.loadConversations();
    const messages = session.conversations.value[0]?.messages ?? [];
    expect(messages).toHaveLength(2);
    expect(messages[1]?.content).toBe('The telephone was invented by Bell.');
  });

  it('adds replies to the same stored chat in one step each, so neither overwrites the other', async () => {
    const { appendMessage, saveConversation, listConversations } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    const reply = (id: string, createdAt: number) => ({ id, role: 'assistant' as const, content: id, createdAt });
    await Promise.all([appendMessage('c1', reply('a1', 2)), appendMessage('c1', reply('a2', 3))]);
    expect((await listConversations())[0]?.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'a2']);
  });

  it("keeps each reply's draft apart, so one finishing doesn't remove another's", async () => {
    const { clearDraft, readDraft, writeDraft } = await import('../src/chat/draft');
    const reply = (id: string) => ({ id, role: 'assistant' as const, content: id, createdAt: 1 });
    writeDraft('c1', reply('a1'));
    writeDraft('c2', reply('a2'));
    clearDraft('a2');
    expect(readDraft('a1')?.message.content).toBe('a1');
    expect(readDraft('a2')).toBeNull();
  });

  it('still recovers a cut-off reply when a message is sent before chats have loaded', async () => {
    vi.stubGlobal('navigator', { locks: new FakeLocks() });
    llm.generate.mockResolvedValue({ text: 'Hi.', tokens: 1, seconds: 1, interrupted: false });
    const { saveConversation } = await import('../src/chat/store');
    await saveConversation(convo('c1'));
    storage().setItem(KEY('a1'), draft('c1', 'a1', 'The telephone was'));
    const session = await import('../src/chat/session');
    const sent = session.send('hello');
    await session.loadConversations();
    await sent;
    const c1 = session.conversations.value.find((c) => c.id === 'c1');
    expect(c1?.messages.at(-1)?.content).toBe('The telephone was');
    expect(c1?.messages.at(-1)?.meta?.note).toBe(`${session.CUT_OFF} ${session.SHORTER}`);
  });
});

describe('DraftWriter', () => {
  it('writes the first update at once, then the latest text at most once a second', async () => {
    vi.useFakeTimers();
    const { DraftWriter, readDraft } = await import('../src/chat/draft');
    const w = new DraftWriter('c1', 1000);
    const msg = (content: string) => ({ id: 'a1', role: 'assistant' as const, content, createdAt: 1, meta: { status: 'Thinking…' } });
    w.update(msg('a'));
    expect(readDraft('a1')?.message.content).toBe('a');
    expect(readDraft('a1')?.message.meta?.status).toBeUndefined();
    w.update(msg('ab'));
    w.update(msg('abc'));
    expect(readDraft('a1')?.message.content).toBe('a');
    vi.advanceTimersByTime(1000);
    expect(readDraft('a1')?.message.content).toBe('abc');
    w.update(msg('abcd'));
    w.close();
    vi.advanceTimersByTime(2000);
    // Closed: the pending write is dropped, so a finished reply's draft isn't written again.
    expect(readDraft('a1')?.message.content).toBe('abc');
  });

  it('writes nothing until the reply holds its lock', async () => {
    const { DraftWriter, readDraft } = await import('../src/chat/draft');
    let grant = () => undefined as void;
    const w = new DraftWriter('c1', 1000, new Promise<void>((r) => (grant = r)));
    w.update({ id: 'a1', role: 'assistant', content: 'Hello', createdAt: 1 });
    expect(readDraft('a1')).toBeNull();
    grant();
    await vi.waitFor(() => expect(readDraft('a1')?.message.content).toBe('Hello'));
  });

  it('lets the caller wait for an urgent write until the lock is held', async () => {
    const { DraftWriter, readDraft } = await import('../src/chat/draft');
    let grant = () => undefined as void;
    const w = new DraftWriter('c1', 1000, new Promise<void>((r) => (grant = r)));
    let written = false;
    const done = w.updateNow({ id: 'a1', role: 'assistant', content: '', createdAt: 1, meta: { model: 'M' } }).then(() => {
      written = readDraft('a1')?.message.meta?.model === 'M';
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(readDraft('a1')).toBeNull();
    grant();
    await done;
    expect(written).toBe(true);
  });
});
