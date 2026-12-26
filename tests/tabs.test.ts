import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation } from '../src/chat/store';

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

beforeEach(async () => {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
  vi.resetModules();
  llm.generate.mockReset();
  llm.generate.mockResolvedValue({ text: 'An answer.', tokens: 3, seconds: 1, interrupted: false });
  const { clearConversations } = await import('../src/chat/store');
  await clearConversations();
});

const msg = (id: string, role: ChatMessage['role'], createdAt: number, content = id): ChatMessage => ({ id, role, content, createdAt });

function convo(messages: ChatMessage[], extra: Partial<Conversation> = {}): Conversation {
  return { id: 'c1', title: 'Chat', createdAt: 1, updatedAt: 1, messages, ...extra };
}

describe('merging two copies of a chat', () => {
  it('keeps every message from both, in time order', async () => {
    const { mergeConversations } = await import('../src/chat/store');
    const mine = convo([msg('u1', 'user', 1), msg('a1', 'assistant', 2), msg('u3', 'user', 5)], { updatedAt: 5 });
    const other = convo([msg('u1', 'user', 1, 'older text'), msg('a1', 'assistant', 2), msg('u2', 'user', 3), msg('a2', 'assistant', 4)], {
      title: 'Their title',
      createdAt: 0,
      updatedAt: 4,
    });
    const m = mergeConversations(mine, other);
    expect(m.messages.map((x) => x.id)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3']);
    // Mine wins where both have it.
    expect(m.messages[0]?.content).toBe('u1');
    expect(m.title).toBe('Chat');
    expect([m.createdAt, m.updatedAt]).toEqual([0, 5]);
    expect(m.removed).toBeUndefined();
  });

  it('leaves out messages either copy removed', async () => {
    const { mergeConversations } = await import('../src/chat/store');
    const mine = convo([msg('u1', 'user', 1), msg('u9', 'user', 9)], { removed: ['u2', 'a2'] });
    const other = convo([msg('u1', 'user', 1), msg('u2', 'user', 3), msg('a2', 'assistant', 4), msg('x', 'user', 6)], { removed: ['u9'] });
    const m = mergeConversations(mine, other);
    expect(m.messages.map((x) => x.id)).toEqual(['u1', 'x']);
    expect(new Set(m.removed)).toEqual(new Set(['u2', 'a2', 'u9']));
  });

  it('saves without overwriting a message another tab stored meanwhile', async () => {
    const { appendMessage, getConversation, saveConversation } = await import('../src/chat/store');
    const base = convo([msg('u1', 'user', 1)]);
    await saveConversation(base);
    await appendMessage('c1', msg('a1', 'assistant', 2));
    const stored = await saveConversation({ ...base, messages: [...base.messages, msg('u2', 'user', 3)], updatedAt: 3 });
    expect(stored.messages.map((x) => x.id)).toEqual(['u1', 'a1', 'u2']);
    expect((await getConversation('c1'))?.messages.map((x) => x.id)).toEqual(['u1', 'a1', 'u2']);
  });

  it('drops removed ids from an imported file', async () => {
    const { parseExport } = await import('../src/chat/store');
    const [c] = parseExport({ app: 'edgechat', conversations: [convo([msg('u1', 'user', 1)], { removed: [5] as unknown as string[] })] });
    expect(c).not.toHaveProperty('removed');
  });
});

describe('several tabs', () => {
  it("shows a message another tab added, when told", async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    await store.appendMessage('c1', msg('a1', 'assistant', 2));
    await session.onTabMessage({ type: 'changed', id: 'c1' });
    expect(session.conversations.value[0]?.messages.map((x) => x.id)).toEqual(['u1', 'a1']);
  });

  it('shows a pin or folder set in another tab, and keeps it when this tab sends', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1), msg('a1', 'assistant', 2)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.activeId.value = 'c1';
    // The other tab pins the chat and files it.
    await store.saveConversation(
      convo([msg('u1', 'user', 1), msg('a1', 'assistant', 2)], { pinned: true, pinnedAt: 50, folder: 'Work', folderAt: 50 }),
    );
    await session.onTabMessage({ type: 'changed', id: 'c1' });
    expect(session.active.value).toMatchObject({ pinned: true, folder: 'Work' });
    // This tab's next message doesn't undo it.
    await session.send('more');
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.messages).toHaveLength(4));
    expect(await store.getConversation('c1')).toMatchObject({ pinned: true, folder: 'Work' });
  });

  it('keeps a pin or folder set in another tab when this tab sends before it heard', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1), msg('a1', 'assistant', 2)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.activeId.value = 'c1';
    await store.saveConversation(
      convo([msg('u1', 'user', 1), msg('a1', 'assistant', 2)], { pinned: true, pinnedAt: 50, folder: 'Work', folderAt: 50 }),
    );
    // No 'changed' delivered: this tab's copy has neither.
    expect(session.active.value?.pinned).toBeUndefined();
    await session.send('more');
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.messages).toHaveLength(4));
    expect(await store.getConversation('c1')).toMatchObject({ pinned: true, folder: 'Work' });
    // And this tab's own list picks them up from the save.
    await vi.waitFor(() => expect(session.active.value).toMatchObject({ pinned: true, folder: 'Work' }));
  });

  it('keeps a folder chosen in another tab when this tab pins the chat', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    await store.saveConversation(convo([msg('u1', 'user', 1)], { folder: 'Work', folderAt: 50 }));
    session.organize('c1', { pinned: true });
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.pinned).toBe(true));
    expect((await store.getConversation('c1'))?.folder).toBe('Work');
  });

  it('lets a choice here replace one from a backup stamped by a clock that ran ahead', async () => {
    const store = await import('../src/chat/store');
    const future = Date.now() + 1e10;
    await store.saveConversation(convo([msg('u1', 'user', 1)], { pinned: true, pinnedAt: future, folder: 'Work', folderAt: future }));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.organize('c1', { pinned: false, folder: null });
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.pinned).toBeUndefined());
    const stored = await store.getConversation('c1');
    expect(stored?.folder).toBeUndefined();
    expect(session.active.value ?? session.conversations.value[0]).not.toHaveProperty('pinned');
  });

  it('keeps a choice made after restoring a backup with times too large to pass, against a stale tab', async () => {
    const store = await import('../src/chat/store');
    const huge = Number.MAX_SAFE_INTEGER + 1; // where adding 1 changes nothing
    const [restored] = store.parseExport({
      app: 'edgechat',
      conversations: [convo([msg('u1', 'user', 1)], { pinned: true, pinnedAt: huge, folder: 'Work', folderAt: huge })],
    });
    if (!restored) throw new Error('backup not parsed');
    expect(restored.pinnedAt).toBeUndefined();
    await store.importConversations([restored]);
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.organize('c1', { pinned: false, folder: null });
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.pinned).toBeUndefined());
    // Another tab that still holds the restored copy saves it.
    await store.saveConversation(restored);
    expect(await store.getConversation('c1')).not.toHaveProperty('pinned');
    expect(await store.getConversation('c1')).not.toHaveProperty('folder');
  });

  it('keeps a choice made here when the same backup, dated ahead, is imported again', async () => {
    const store = await import('../src/chat/store');
    const file = JSON.stringify({
      app: 'edgechat',
      conversations: [convo([msg('u1', 'user', 1)], { pinned: true, pinnedAt: Date.now() + 60_000, folder: 'Work', folderAt: Date.now() + 60_000 })],
    });
    await store.importConversations(store.parseExport(JSON.parse(file)));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.organize('c1', { pinned: false, folder: null });
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.pinned).toBeUndefined());
    // The same file, parsed afresh: nothing in it is newer than the choice made here.
    expect(await store.importConversations(store.parseExport(JSON.parse(file)))).toBe(0);
    expect(await store.getConversation('c1')).not.toHaveProperty('pinned');
    expect(await store.getConversation('c1')).not.toHaveProperty('folder');
  });

  it('keeps the later of two choices made in stale tabs after the clock was set back', async () => {
    const store = await import('../src/chat/store');
    const ahead = Date.now() + 1e9; // stamped while the clock was set later
    await store.saveConversation(convo([msg('u1', 'user', 1)], { folder: 'Old', folderAt: ahead }));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    // Another tab, holding the same copy, files it in Work first.
    const stale = (await store.getConversation('c1'))!;
    await store.saveConversation({ ...stale, folder: 'Work', folderAt: ahead + 1 }, { folder: true });
    // This tab hasn't heard, and files it in Home: the later choice, which must win.
    session.organize('c1', { folder: 'Home' });
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.folder).toBe('Home'));
    await vi.waitFor(() => expect(session.conversations.value[0]?.folder).toBe('Home'));
  });

  it('pins, files and unfiles a chat without moving it in time', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1)], { updatedAt: 7 }));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.organize('c1', { pinned: true, folder: '  Trips  ' });
    expect(session.conversations.value[0]).toMatchObject({ pinned: true, folder: 'Trips', updatedAt: 7 });
    expect(session.folderNames()).toEqual(['Trips']);
    session.organize('c1', { pinned: false, folder: null });
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.pinned).toBeUndefined());
    const stored = await store.getConversation('c1');
    expect(stored?.pinned).toBeUndefined();
    expect(stored?.folder).toBeUndefined();
    expect(stored?.updatedAt).toBe(7);
  });

  it('adds a chat another tab started', async () => {
    const store = await import('../src/chat/store');
    const session = await import('../src/chat/session');
    await session.loadConversations();
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    await session.onTabMessage({ type: 'changed', id: 'c1' });
    expect(session.conversations.value.map((c) => c.id)).toEqual(['c1']);
  });

  it('keeps both tabs\' messages when this tab sends to a chat the other changed', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1), msg('a1', 'assistant', 2)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.activeId.value = 'c1';
    // The other tab asked something meanwhile, and this tab wasn't told yet.
    await store.appendMessage('c1', msg('u2', 'user', 3, 'from the other tab'));
    await session.send('from this tab');
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.messages).toHaveLength(5));
    const stored = await store.getConversation('c1');
    expect(stored?.messages.map((x) => x.content)).toEqual(['u1', 'a1', 'from the other tab', 'from this tab', 'An answer.']);
    await vi.waitFor(() => expect(session.active.value?.messages).toHaveLength(5));
  });

  it('closes a chat another tab deleted', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.activeId.value = 'c1';
    await session.onTabMessage({ type: 'deleted', id: 'c1' });
    expect(session.conversations.value).toEqual([]);
    expect(session.activeId.value).toBeNull();
  });

  it('keeps a chat deleted here deleted, even if another tab reports a change', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    await session.removeConversation('c1');
    // A stale copy, written back by the other tab before it heard about the delete.
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    await session.onTabMessage({ type: 'changed', id: 'c1' });
    expect(session.conversations.value).toEqual([]);
  });

  it('empties the list when another tab deletes everything', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1)]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    await session.onTabMessage({ type: 'cleared' });
    expect(session.conversations.value).toEqual([]);
  });

  it('ignores messages that are not from EdgeChat', async () => {
    const session = await import('../src/chat/session');
    await session.loadConversations();
    for (const m of [null, 'x', { type: 'changed' }, { type: 'deleted', id: 4 }, { type: 'other' }]) {
      await session.onTabMessage(m as never);
    }
    expect(session.conversations.value).toEqual([]);
  });

  it('does not bring back a reply that Regenerate replaced', async () => {
    const store = await import('../src/chat/store');
    await store.saveConversation(convo([msg('u1', 'user', 1, 'question'), msg('a1', 'assistant', 2, 'old answer')]));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.activeId.value = 'c1';
    await session.regenerate();
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.messages.map((x) => x.content)).toEqual(['question', 'An answer.']));
    expect(session.active.value?.messages.map((x) => x.content)).toEqual(['question', 'An answer.']);
  });
  it('shows a Regenerate from another tab even when the lists keep their lengths', async () => {
    const store = await import('../src/chat/store');
    const full = Array.from({ length: 100 }, (_, i) => `r${i}`);
    await store.saveConversation(convo([msg('u0', 'user', 1, 'question'), msg('a0', 'assistant', 2, 'old answer')], { removed: full }));
    const session = await import('../src/chat/session');
    await session.loadConversations();
    session.activeId.value = 'c1';
    // The other tab regenerated: the same number of messages, and the removed list stays full.
    await store.saveConversation(
      convo([msg('uA', 'user', 3, 'question'), msg('aA', 'assistant', 4, 'new answer')], { removed: [...full, 'u0', 'a0'] }),
    );
    await session.send('from this tab');
    await vi.waitFor(async () => expect((await store.getConversation('c1'))?.messages).toHaveLength(4));
    await vi.waitFor(() =>
      expect(session.active.value?.messages.map((x) => x.content)).toEqual(['question', 'new answer', 'from this tab', 'An answer.']),
    );
  });
});
