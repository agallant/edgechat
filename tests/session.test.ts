import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  failSave: new Set<string>(),
  failClear: false,
  failList: false,
  cleared: 0,
  stored: [] as { id: string; title: string; createdAt: number; updatedAt: number; messages: never[] }[],
}));

vi.mock('../src/chat/store', async (orig) => {
  const real = await orig<typeof import('../src/chat/store')>();
  return {
    ...real,
    saveConversation: async (c: { id: string }) => {
      if (store.failSave.has(c.id)) throw new Error('quota');
    },
    deleteConversation: async () => undefined,
    clearConversations: async () => {
      if (store.failClear) throw new Error('blocked');
      store.cleared++;
    },
    listConversations: async () => {
      if (store.failList) throw new Error('unavailable');
      return store.stored;
    },
  };
});

const session = await import('../src/chat/session');
await session.loadConversations();

const convo = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, messages: [] });
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('chat persistence', () => {
  beforeEach(async () => {
    store.failSave.clear();
    store.failClear = false;
    store.stored = [];
    store.failList = false;
    await session.removeAllConversations();
  });

  it('keeps warning while any chat is unsaved, and clears when it saves', async () => {
    store.failSave.add('a');
    session.upsert(convo('a'));
    session.upsert(convo('b'));
    await settle();
    expect(session.saveError.value).not.toBeNull();
    await session.removeConversation('b');
    await settle();
    expect(session.saveError.value).not.toBeNull();
    store.failSave.clear();
    session.upsert(convo('a'));
    await settle();
    expect(session.saveError.value).toBeNull();
  });

  it('exports what is in memory, including unsaved chats', async () => {
    store.failSave.add('x');
    session.upsert(convo('x'));
    expect((await session.exportChats()).conversations.map((c) => c.id)).toEqual(['x']);
  });

  it('reports a failed clear after emptying memory', async () => {
    session.upsert(convo('y'));
    store.failClear = true;
    await expect(session.removeAllConversations()).rejects.toThrow('blocked');
    expect(session.conversations.value).toEqual([]);
  });

  it('keeps unsaved chats when reloading from storage', async () => {
    store.failSave.add('u');
    session.upsert({ ...convo('u'), title: 'new' });
    await settle();
    store.stored = [{ ...convo('u'), title: 'old' }, convo('s')];
    await session.loadConversations();
    const byId = Object.fromEntries(session.conversations.value.map((c) => [c.id, c.title]));
    expect(byId).toEqual({ u: 'new', s: 's' });
  });

  it('still clears storage after a failed load, and reports a failed clear', async () => {
    store.failList = true;
    await session.loadConversations();
    const before = store.cleared;
    await session.removeAllConversations();
    expect(store.cleared).toBe(before + 1);
    store.failClear = true;
    await expect(session.removeAllConversations()).rejects.toThrow('blocked');
  });
});
