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

/**
 * Chat `c` with `message` added in its place by time, and `updatedAt` at least `at`. Used to put
 * back a recovered reply, which may predate messages sent since.
 */
export function withMessage(c: Conversation, message: ChatMessage, at = message.createdAt): Conversation {
  const messages = [...c.messages];
  const i = messages.findIndex((m) => m.createdAt > message.createdAt);
  messages.splice(i === -1 ? messages.length : i, 0, message);
  return { ...c, updatedAt: Math.max(c.updatedAt, at), messages };
}

/**
 * Add `message` to stored chat `id` unless it's already there, in one transaction, so two tabs
 * adding replies to the same chat can't overwrite each other's. Returns the chat as stored
 * afterwards, or undefined when there's no such chat.
 */
export async function appendMessage(id: string, message: ChatMessage, at?: number): Promise<Conversation | undefined> {
  const tx = (await db()).transaction('conversations', 'readwrite');
  const c = await tx.store.get(id);
  let result = c;
  if (c && !c.messages.some((m) => m.id === message.id)) {
    result = withMessage(c, message, at);
    await tx.store.put(result);
  }
  await tx.done;
  return result;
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

const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const TOOL_IDS = new Set<string>(['calculator', 'units', 'datetime', 'random', 'numbers', 'text', 'stats', 'money', 'colors', 'reference', 'elements', 'dev', 'equations', 'sky', 'codes', 'timer', 'weather', 'currency', 'dictionary', 'wikipedia', 'notes']);

/** A web link, or the in-app link to the Notes screen that note sources use. */
function isWebUrl(v: unknown): v is string {
  if (!str(v)) return false;
  if (v === '#notes') return true;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function cleanCard(v: unknown): Card | undefined {
  const c = v as Partial<Card> | null;
  if (!c || typeof c !== 'object' || !str(c.label) || !str(c.headline)) return undefined;
  const rows = Array.isArray(c.rows) ? c.rows.filter((r) => !!r && str(r.label) && str(r.value)).map((r) => ({ label: r.label, value: r.value })) : undefined;
  return {
    label: c.label,
    headline: c.headline,
    ...(str(c.lead) && { lead: c.lead }),
    ...(str(c.sub) && { sub: c.sub }),
    ...(rows?.length && { rows }),
    ...(isHexColor(c.swatch) && { swatch: c.swatch }),
    ...(isHexColor(c.swatch) && isHexColor(c.swatchText) && { swatchText: c.swatchText }),
    ...(c.timer && num(c.timer.endsAt) && num(c.timer.seconds) && c.timer.seconds > 0 && { timer: { endsAt: c.timer.endsAt, seconds: c.timer.seconds } }),
    ...(c.stopwatch && num(c.stopwatch.startedAt) && c.stopwatch.startedAt > 0 && { stopwatch: { startedAt: c.stopwatch.startedAt } }),
  };
}

/** Only plain #rrggbb colors reach a style, whatever an imported file holds. */
function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[\da-f]{6}$/i.test(v);
}

/**
 * Keep only well-formed metadata from an imported message, so a hand-edited file can't break
 * rendering (e.g. `sources: "x"`) or smuggle a non-web link into a source.
 */
function cleanMeta(v: unknown): MessageMeta | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const m = v as Record<string, unknown>;
  const out: MessageMeta = {};
  if (str(m.model)) out.model = m.model;
  if (num(m.tokens)) out.tokens = m.tokens;
  if (num(m.seconds)) out.seconds = m.seconds;
  if (typeof m.interrupted === 'boolean') out.interrupted = m.interrupted;
  if (str(m.error)) out.error = m.error;
  if (str(m.note)) out.note = m.note;
  if (str(m.tool) && TOOL_IDS.has(m.tool)) out.tool = m.tool as ToolId;
  const card = cleanCard(m.card);
  if (card) out.card = card;
  if (Array.isArray(m.sources)) {
    const sources = (m.sources as Partial<Source>[])
      .filter((x) => !!x && str(x.title) && isWebUrl(x.url))
      .map((x) => ({ title: x.title as string, url: x.url as string }));
    if (sources.length) out.sources = sources;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Validate an imported file's shape; returns the conversations or throws. */
export function parseExport(json: unknown): Conversation[] {
  const file = json as Partial<ExportFile> | null;
  if (!file || file.app !== 'edgechat' || !Array.isArray(file.conversations)) {
    throw new Error('This file is not an EdgeChat export.');
  }
  return file.conversations
    .filter(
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
    )
    .map((c) => ({
      ...c,
      messages: c.messages.map((m) => {
        const meta = cleanMeta(m.meta);
        const msg: ChatMessage = { id: m.id, role: m.role, content: m.content, createdAt: num(m.createdAt) ? m.createdAt : c.createdAt };
        if (meta) msg.meta = meta;
        return msg;
      }),
    }));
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
