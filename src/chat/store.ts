import { isPhotoDataUrl } from '../vision/photo';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Card, Source, ToolId } from '../onebox/types';
import { parseArticleHash } from '../zim/search';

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
  /** A photo the message asks about, as a small JPEG data URL (user messages only). */
  image?: string;
  meta?: MessageMeta;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  /**
   * Ids of messages taken out of the chat (Regenerate drops the last reply), so merging with a
   * copy from another tab that still has them doesn't bring them back.
   */
  removed?: string[];
  /** Kept at the top of the chat list. */
  pinned?: true;
  /** The folder it's filed in, by name. */
  folder?: string;
  /** When `pinned` last changed (set or cleared), so the latest choice wins when copies are merged. */
  pinnedAt?: number;
  /** When `folder` last changed (set or cleared), likewise, apart from the pin. */
  folderAt?: number;
}

/** Longest folder name kept. */
export const MAX_FOLDER = 60;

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

export async function getConversation(id: string): Promise<Conversation | undefined> {
  return (await db()).get('conversations', id);
}

/** How many removed-message ids a chat remembers; older ones can no longer be in any tab. */
export const MAX_REMOVED = 100;

/**
 * Chat `mine` combined with `other`, another copy of the same chat (stored, or from another tab):
 * every message either has, minus those either removed, in time order. A message both have keeps
 * `mine`'s version, and so do the title and settings; the times are the widest of the two.
 */
export function mergeConversations(mine: Conversation, other: Conversation | undefined): Conversation {
  if (!other || other === mine) return mine;
  const removed = [...new Set([...(other.removed ?? []), ...(mine.removed ?? [])])].slice(-MAX_REMOVED);
  const gone = new Set(removed);
  const ids = new Set(mine.messages.map((m) => m.id));
  const messages = mine.messages.filter((m) => !gone.has(m.id));
  for (const m of other.messages) {
    if (ids.has(m.id) || gone.has(m.id)) continue;
    // In by time, after any message from the same moment, as withMessage does.
    const i = messages.findIndex((x) => x.createdAt > m.createdAt);
    messages.splice(i === -1 ? messages.length : i, 0, m);
  }
  const merged: Conversation = {
    ...mine,
    createdAt: Math.min(mine.createdAt, other.createdAt),
    updatedAt: Math.max(mine.updatedAt, other.updatedAt),
    messages,
  };
  if (removed.length) merged.removed = removed;
  else delete merged.removed;
  // Pin and folder: whichever copy changed each last (another tab may have filed the chat meanwhile).
  return withOrganization(merged, mine, other);
}

/**
 * `into`, with its pin taken from whichever of `a` and `b` changed it last, and its folder
 * likewise, each on its own: pinning in one tab doesn't undo a folder chosen in another. A tie
 * goes by the value itself (pinned over not, the later folder name in sort order), so every tab
 * settles on the same choice whichever copy it merges first.
 */
export function withOrganization(into: Conversation, a: Conversation, b: Conversation): Conversation {
  const out: Conversation = { ...into };
  delete out.pinned;
  delete out.pinnedAt;
  delete out.folder;
  delete out.folderAt;
  const pin = later(a.pinnedAt, b.pinnedAt, a.pinned ? 1 : 0, b.pinned ? 1 : 0) ? b : a;
  if (pin.pinned) out.pinned = true;
  if (pin.pinnedAt !== undefined) out.pinnedAt = pin.pinnedAt;
  const filed = later(a.folderAt, b.folderAt, a.folder ?? '', b.folder ?? '') ? b : a;
  if (filed.folder) out.folder = filed.folder;
  if (filed.folderAt !== undefined) out.folderAt = filed.folderAt;
  return out;
}

/** Whether `b`'s choice (time `bt`, value `bv`) beats `a`'s: later, or as late with the greater value. */
function later<T extends number | string>(at: number | undefined, bt: number | undefined, av: T, bv: T): boolean {
  const x = at ?? 0;
  const y = bt ?? 0;
  return y > x || (y === x && bv > av);
}

/** Whether two copies of a chat have the same pin and folder, with the same times. */
export function sameOrganization(a: Conversation, b: Conversation): boolean {
  return a.pinned === b.pinned && a.pinnedAt === b.pinnedAt && a.folder === b.folder && a.folderAt === b.folderAt;
}

/** A folder name as kept: one line, trimmed, at most MAX_FOLDER characters; empty for none. */
export function cleanFolder(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER).trim() : '';
}

/**
 * Save chat `c`, merged in one transaction with the stored copy, so a message another tab added
 * meanwhile isn't overwritten. Returns the chat as stored.
 */
/** Which of a chat's pin and folder a save is a new choice of, to be stamped later than the stored one. */
export interface Chosen {
  pinned?: boolean;
  folder?: boolean;
}

export async function saveConversation(c: Conversation, chosen: Chosen = {}): Promise<Conversation> {
  const tx = (await db()).transaction('conversations', 'readwrite');
  // A failed write rejects through the awaited request below; this only marks tx.done as handled.
  tx.done.catch(() => undefined);
  const stored = await tx.store.get(c.id);
  // A new choice outranks whatever is stored, read in this same transaction: another tab's choice
  // made meanwhile, or one stamped while the clock was set later, still gives way to it.
  if (stored && chosen.pinned) c = { ...c, pinnedAt: Math.max(c.pinnedAt ?? 0, (stored.pinnedAt ?? 0) + 1) };
  if (stored && chosen.folder) c = { ...c, folderAt: Math.max(c.folderAt ?? 0, (stored.folderAt ?? 0) + 1) };
  const merged = mergeConversations(c, stored);
  await tx.store.put(merged);
  await tx.done;
  return merged;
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

/**
 * A pin or folder time worth keeping from a backup: positive and a whole number below 2^53, where
 * adding 1 still counts. Times this app stamps (now, or 1 past a kept time) stay in that range for
 * any real clock, so they survive an export and a restore.
 */
const choiceTime = (v: unknown): v is number => num(v) && Number.isSafeInteger(v) && v > 0 && v < Number.MAX_SAFE_INTEGER;
const TOOL_IDS = new Set<string>(['calculator', 'units', 'datetime', 'random', 'numbers', 'text', 'stats', 'money', 'colors', 'reference', 'elements', 'dev', 'equations', 'sky', 'codes', 'timer', 'weather', 'currency', 'dictionary', 'holidays', 'facts', 'quakes', 'books', 'crypto', 'wikipedia', 'knowledge', 'notes']);

/** A web link, or an in-app one: the Notes screen, or an article in an offline collection. */
function isWebUrl(v: unknown): v is string {
  if (!str(v)) return false;
  if (v === '#notes') return true;
  if (v.startsWith('#knowledge/')) return parseArticleHash(v) !== null;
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
    ...(str(c.note) && { note: c.note }),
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
    .map(({ removed: _removed, pinned, folder, pinnedAt, folderAt, ...c }) => {
      const out: Conversation = {
        ...c,
        messages: c.messages.map((m) => {
          const meta = cleanMeta(m.meta);
          const msg: ChatMessage = { id: m.id, role: m.role, content: m.content, createdAt: num(m.createdAt) ? m.createdAt : c.createdAt };
          if (meta) msg.meta = meta;
          if (m.role === 'user' && isPhotoDataUrl(m.image)) msg.image = m.image;
          return msg;
        }),
      };
      const name = cleanFolder(folder);
      if (pinned === true) out.pinned = true;
      if (name) out.folder = name;
      // A time is kept without its setting too: it records that the pin or folder was cleared. It is
      // kept as it is, so importing the same file again changes nothing; a choice made here is
      // stamped later than the stored one anyway (saveConversation). One that is zero or less, or
      // too large to add 1 to, means nothing and is dropped.
      if (choiceTime(pinnedAt)) out.pinnedAt = pinnedAt;
      if (choiceTime(folderAt)) out.folderAt = folderAt;
      return out;
    });
}

/**
 * Add imported conversations, keeping the newer copy when an id already exists. Pin and folder
 * go by their own times instead: the later choice of each wins, whichever copy's messages are kept.
 */
export async function importConversations(items: Conversation[]): Promise<number> {
  const d = await db();
  let added = 0;
  for (const c of items) {
    // Read, choose and write in one transaction, so a message another tab saves meanwhile isn't lost.
    const tx = d.transaction('conversations', 'readwrite');
    // A failed write rejects through the awaited request below; this only marks tx.done as handled.
    tx.done.catch(() => {});
    const existing = await tx.store.get(c.id);
    let next: Conversation | undefined = c;
    if (existing) {
      const newer = existing.updatedAt < c.updatedAt;
      next = withOrganization(newer ? c : existing, existing, c);
      if (!newer && sameOrganization(next, existing)) next = undefined;
    }
    if (next) {
      await tx.store.put(next);
      added++;
    }
    await tx.done;
  }
  return added;
}
