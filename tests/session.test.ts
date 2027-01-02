import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  failSave: new Set<string>(),
  failClear: false,
  failDelete: false,
  failList: false,
  holdList: null as Promise<void> | null,
  holdSave: null as Promise<void> | null,
  cleared: 0,
  stored: [] as { id: string; title: string; createdAt: number; updatedAt: number; messages: never[] }[],
}));

vi.mock('../src/chat/store', async (orig) => {
  const real = await orig<typeof import('../src/chat/store')>();
  return {
    ...real,
    saveConversation: async (c: { id: string }) => {
      if (store.holdSave) await store.holdSave;
      if (store.failSave.has(c.id)) throw new Error('quota');
      return c;
    },
    deleteConversation: async () => {
      if (store.failDelete) throw new Error('blocked');
    },
    clearConversations: async () => {
      if (store.failClear) throw new Error('blocked');
      store.cleared++;
    },
    listConversations: async () => {
      if (store.failList) throw new Error('unavailable');
      const snapshot = store.stored;
      if (store.holdList) await store.holdList;
      return snapshot;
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
    store.failDelete = false;
    store.stored = [];
    store.failList = false;
    store.holdList = null;
    store.holdSave = null;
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

  it('reads storage again for an export, so chats another tab saved are in it', async () => {
    store.stored = [];
    await session.loadConversations();
    // Another tab imports a chat; this tab hasn't reloaded.
    store.stored = [convo('other-tab')];
    expect((await session.exportChats()).conversations.map((c) => c.id)).toContain('other-tab');
    expect(session.storedChatsRead()).toBe(true);
    // And if that read fails, the export says so.
    store.failList = true;
    await session.exportChats();
    expect(session.storedChatsRead()).toBe(false);
    store.failList = false;
  });

  it('does not count an export read that a delete-all made stale', async () => {
    store.stored = [convo('kept')];
    await session.loadConversations();
    let release = () => undefined as void;
    store.holdList = new Promise<void>((r) => (release = r));
    const exporting = session.exportChats();
    await settle(); // the export's read is now waiting on storage
    // Delete everything while the export reads; the delete fails, so the chat is still stored.
    store.failClear = true;
    await expect(session.removeAllConversations()).rejects.toThrow('blocked');
    release();
    store.holdList = null;
    expect((await exporting).conversations).toEqual([]);
    expect(session.storedChatsRead()).toBe(false);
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
    await session.exportChats();
    // An export now holds only the chats in memory, so it isn't a full backup.
    expect(session.storedChatsRead()).toBe(false);
    const before = store.cleared;
    await session.removeAllConversations();
    expect(store.cleared).toBe(before + 1);
    store.failClear = true;
    await expect(session.removeAllConversations()).rejects.toThrow('blocked');
    store.failList = false;
    await session.exportChats();
    expect(session.storedChatsRead()).toBe(true);
  });

  it('keeps a reply that lands while a reload is reading storage', async () => {
    const reply = { id: 'm1', role: 'assistant' as const, content: 'the reply', createdAt: 2 };
    store.stored = [{ ...convo('r'), title: 'before reply' }];
    let release = () => undefined as void;
    let releaseSave = () => undefined as void;
    store.holdList = new Promise<void>((r) => (release = r));
    store.holdSave = new Promise<void>((r) => (releaseSave = r));
    const reload = session.loadConversations();
    store.failSave.add('r');
    session.upsert({ ...convo('r'), title: 'with reply', updatedAt: 2, messages: [reply] });
    release();
    await reload; // the save is still pending here, so 'r' isn't marked failed yet
    releaseSave();
    await settle();
    expect(session.conversations.value.find((c) => c.id === 'r')?.messages).toEqual([reply]);
    expect((await session.exportChats()).conversations.find((c) => c.id === 'r')?.messages).toEqual([reply]);
    expect(session.saveError.value).not.toBeNull();
  });

  it('warns differently when a delete fails, until it is retried', async () => {
    session.upsert(convo('d'));
    await settle();
    store.failDelete = true;
    await session.removeConversation('d');
    await settle();
    expect(session.saveError.value).toMatch(/may come back/);
    expect(session.saveError.value).not.toMatch(/couldn't be saved/);
    store.failDelete = false;
    await session.removeConversation('d');
    await settle();
    expect(session.saveError.value).toBeNull();
  });

  it('does not bring chats back when a read started before delete-all', async () => {
    store.stored = [convo('old')];
    let release = () => undefined as void;
    store.holdList = new Promise<void>((r) => (release = r));
    const reload = session.loadConversations();
    await session.removeAllConversations();
    release();
    await reload;
    expect(session.conversations.value).toEqual([]);
  });
});
