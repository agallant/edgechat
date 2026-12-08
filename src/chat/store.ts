import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Card, Source, ToolId } from '../onebox/types';

export interface MessageMeta {
  model?: string;
  tokens?: number;
  seconds?: number;
  interrupted?: boolean;
  error?: string;
  /** The one-box tool that answered or supplied context. */
  tool?: ToolId;
  card?: Card;
  sources?: Source[];
  /** A short note shown under the reply, e.g. why a lookup was skipped. */
  note?: string;
  /** Progress text while a tool runs ("Searching Wikipedia…"). Not saved. */
  status?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  meta?: MessageMeta;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

interface EdgeChatDB extends DBSchema {
  conversations: {
    key: string;
    value: Conversation;
    indexes: { updatedAt: number };
  };
}

let dbPromise: Promise<IDBPDatabase<EdgeChatDB>> | null = null;

function db(): Promise<IDBPDatabase<EdgeChatDB>> {
  dbPromise ??= openDB<EdgeChatDB>('edgechat', 1, {
    upgrade(d) {
      const store = d.createObjectStore('conversations', { keyPath: 'id' });
      store.createIndex('updatedAt', 'updatedAt');
    },
  });
  return dbPromise;
}

export async function listConversations(): Promise<Conversation[]> {
  const all = await (await db()).getAllFromIndex('conversations', 'updatedAt');
  return all.reverse();
}

export async function saveConversation(c: Conversation): Promise<void> {
  await (await db()).put('conversations', c);
}

export async function deleteConversation(id: string): Promise<void> {
  await (await db()).delete('conversations', id);
}

export async function clearConversations(): Promise<void> {
  await (await db()).clear('conversations');
}

/** A short title from the first message: its first line, trimmed to a few words. */
export function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]?.replace(/\s+/g, ' ') ?? '';
  if (line.length <= 48) return line || 'New chat';
  const cut = line.slice(0, 48);
  const space = cut.lastIndexOf(' ');
  return `${space > 24 ? cut.slice(0, space) : cut}…`;
}

export interface ExportFile {
  app: 'edgechat';
  version: 1;
  exportedAt: string;
  conversations: Conversation[];
}

export function exportFile(conversations: Conversation[]): ExportFile {
  return { app: 'edgechat', version: 1, exportedAt: new Date().toISOString(), conversations };
}

export async function exportAll(): Promise<ExportFile> {
  return exportFile(await listConversations());
}

/** Validate an imported file's shape; returns the conversations or throws. */
export function parseExport(json: unknown): Conversation[] {
  const file = json as Partial<ExportFile> | null;
  if (!file || file.app !== 'edgechat' || !Array.isArray(file.conversations)) {
    throw new Error('This file is not an EdgeChat export.');
  }
  return file.conversations.filter(
    (c): c is Conversation =>
      !!c &&
      typeof c.id === 'string' &&
      typeof c.title === 'string' &&
      typeof c.updatedAt === 'number' &&
      typeof c.createdAt === 'number' &&
      Array.isArray(c.messages) &&
      c.messages.every(
        (m) => !!m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
      ),
  );
}

/** Add imported conversations, keeping the newer copy when an id already exists. */
export async function importConversations(items: Conversation[]): Promise<number> {
  const d = await db();
  let added = 0;
  for (const c of items) {
    const existing = await d.get('conversations', c.id);
    if (!existing || existing.updatedAt < c.updatedAt) {
      await d.put('conversations', c);
      added++;
    }
  }
  return added;
}
