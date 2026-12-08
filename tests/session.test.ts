import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ failSave: new Set<string>(), failClear: false }));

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
    },
    listConversations: async () => [],
  };
});

const session = await import('../src/chat/session');

const convo = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, messages: [] });
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('chat persistence', () => {
  beforeEach(async () => {
    store.failSave.clear();
    store.failClear = false;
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
    expect(session.exportChats().conversations.map((c) => c.id)).toEqual(['x']);
  });

  it('reports a failed clear after emptying memory', async () => {
    session.upsert(convo('y'));
    store.failClear = true;
    await expect(session.removeAllConversations()).rejects.toThrow('blocked');
    expect(session.conversations.value).toEqual([]);
  });
});
