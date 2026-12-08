import { computed, signal } from '@preact/signals';
import { engine, generate, interrupt, loadedModel } from '../llm/engine';
import type { ChatTurn } from '../llm/protocol';
import { settings } from '../settings';
import {
  clearConversations,
  deleteConversation,
  exportFile,
  listConversations,
  saveConversation,
  titleFrom,
  type ChatMessage,
  type Conversation,
  type ExportFile,
} from './store';

export const conversations = signal<Conversation[]>([]);
export const activeId = signal<string | null>(null);
/** The assistant message currently streaming, rendered live without saving every token. */
export const streaming = signal<{ conversationId: string; message: ChatMessage } | null>(null);

type Failure = 'save' | 'delete';
/** Chats whose latest save or delete failed, by id. Cleared when a later one succeeds. */
const failed = signal<ReadonlyMap<string, Failure>>(new Map());
/** IndexedDB couldn't even be opened (e.g. some private modes): chats live in memory only. */
const storageDown = signal(false);

/**
 * Set while what's on the device doesn't match what's shown. Unsaved chats live only in memory, so
 * the warning says they'll be gone after closing and points to Export; chats whose delete failed
 * are still stored, so it says they may come back.
 */
export const saveError = computed(() => {
  const kinds = new Set(failed.value.values());
  const parts: string[] = [];
  if (storageDown.value || kinds.has('save')) {
    parts.push(
      "Some chats couldn't be saved on this device, so they'll be gone when EdgeChat closes. Export them from Settings to keep them.",
    );
  }
  if (kinds.has('delete')) {
    parts.push("Some deleted chats couldn't be removed from this device and may come back next time EdgeChat opens. Delete them again if they do.");
  }
  return parts.length ? parts.join(' ') : null;
});

export const active = computed(() => conversations.value.find((c) => c.id === activeId.value) ?? null);

// Only the latest save or delete of a chat decides whether it's stored, whatever order they settle in.
const latestOp = new Map<string, number>();
let opCount = 0;
/** Bumped by delete-all, so a storage read that started before it doesn't bring chats back. */
let clears = 0;

let markLoaded: () => void = () => undefined;
/** Settles once the first load from storage has finished, whether or not it worked. */
const firstLoad = new Promise<void>((resolve) => (markLoaded = resolve));

/**
 * Read the chats from storage. A chat whose latest change failed to save, or that changed while
 * the read was running (the read may predate it), keeps its in-memory version (or stays deleted),
 * so a reload, say after an import, can't undo unsaved or newer work.
 */
export async function loadConversations(): Promise<void> {
  const started = opCount;
  const clearsBefore = clears;
  try {
    const stored = await listConversations();
    // Everything was deleted while we read: the listing is stale, so keep memory as it is.
    if (clears !== clearsBefore) return;
    const unsaved = failed.value;
    const mine = (id: string) => unsaved.has(id) || (latestOp.get(id) ?? 0) > started;
    const kept = conversations.value.filter((c) => mine(c.id));
    conversations.value = [...stored.filter((c) => !mine(c.id)), ...kept].sort((a, b) => b.updatedAt - a.updatedAt);
    storageDown.value = false;
  } catch {
    storageDown.value = true;
  } finally {
    markLoaded();
  }
}

function markFailed(id: string, failure: Failure | null): void {
  if ((failed.value.get(id) ?? null) === failure) return;
  const next = new Map(failed.value);
  if (failure) next.set(id, failure);
  else next.delete(id);
  failed.value = next;
}


function persist(id: string, op: Promise<void>, kind: Failure): void {
  const mine = ++opCount;
  latestOp.set(id, mine);
  op.then(
    () => latestOp.get(id) === mine && markFailed(id, null),
    () => latestOp.get(id) === mine && markFailed(id, kind),
  );
}

/** Put a chat in memory (newest first) and save it. */
export function upsert(c: Conversation): void {
  const others = conversations.value.filter((x) => x.id !== c.id);
  conversations.value = [c, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
  persist(c.id, saveConversation(c), 'save');
}

export function newChat(): void {
  if (streaming.value) interrupt();
  activeId.value = null;
}

export async function removeConversation(id: string): Promise<void> {
  if (streaming.value?.conversationId === id) interrupt();
  conversations.value = conversations.value.filter((c) => c.id !== id);
  if (activeId.value === id) activeId.value = null;
  persist(id, deleteConversation(id), 'delete');
}

/**
 * Delete every chat. Memory is cleared first, so a reply that finishes meanwhile finds its chat
 * gone and isn't saved again after the store is wiped. Rejects if the stored copies couldn't be
 * deleted (they would come back on reload), so the caller can say so and offer a retry.
 */
export async function removeAllConversations(): Promise<void> {
  if (streaming.value) interrupt();
  conversations.value = [];
  activeId.value = null;
  clears++;
  latestOp.clear();
  failed.value = new Map();
  // Even if listing failed at startup, chats may still be stored: always try the clear.
  await clearConversations();
  storageDown.value = false;
}

/**
 * Everything to export, from memory: it holds every chat loaded from storage plus every change
 * since, including any that failed to save. Waits for the first load so an early export isn't empty.
 */
export async function exportChats(): Promise<ExportFile> {
  await firstLoad;
  return exportFile(conversations.value);
}

function message(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: crypto.randomUUID(), role, content, createdAt: Date.now() };
}

/** Turn stored messages into the prompt: system prompt first, failed replies left out. */
export function toTurns(systemPrompt: string, messages: ChatMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  if (systemPrompt.trim()) turns.push({ role: 'system', content: systemPrompt.trim() });
  for (const m of messages) {
    if (m.role === 'assistant' && (m.meta?.error || !m.content.trim())) continue;
    turns.push({ role: m.role, content: m.content });
  }
  return turns;
}

export async function send(text: string): Promise<void> {
  const content = text.trim();
  const state = engine.value;
  if (!content || state.kind !== 'ready' || streaming.value) return;

  const now = Date.now();
  let convo = active.value;
  if (!convo) {
    convo = { id: crypto.randomUUID(), title: titleFrom(content), createdAt: now, updatedAt: now, messages: [] };
    activeId.value = convo.id;
  }
  const user = message('user', content);
  convo = { ...convo, updatedAt: now, messages: [...convo.messages, user] };
  upsert(convo);

  const reply = message('assistant', '');
  const model = loadedModel.value?.name ?? state.modelId;
  reply.meta = { model };
  streaming.value = { conversationId: convo.id, message: reply };

  const s = settings.value;
  const contextTokens = Math.max(512, Math.min(state.contextLimit, 4096) - s.maxNewTokens);
  try {
    const result = await generate(
      toTurns(s.systemPrompt, convo.messages),
      { maxNewTokens: s.maxNewTokens, temperature: s.temperature, contextTokens },
      (partial) => {
        streaming.value = { conversationId: convo.id, message: { ...reply, content: partial } };
      },
    );
    reply.content = result.text.trim();
    reply.meta = { model, tokens: result.tokens, seconds: result.seconds, interrupted: result.interrupted };
  } catch (err) {
    reply.content = streaming.value?.message.content ?? '';
    reply.meta = { model, error: err instanceof Error ? err.message : String(err) };
  }
  streaming.value = null;
  const latest = conversations.value.find((c) => c.id === convo.id);
  // The chat may have been deleted while the reply was streaming.
  if (latest) upsert({ ...latest, updatedAt: Date.now(), messages: [...latest.messages, reply] });
}

export function stop(): void {
  interrupt();
}

/** Drop the last reply and answer the same question again. */
export async function regenerate(): Promise<void> {
  const convo = active.value;
  if (!convo || streaming.value) return;
  const msgs = [...convo.messages];
  if (msgs.at(-1)?.role === 'assistant') msgs.pop();
  const lastUser = msgs.at(-1);
  if (lastUser?.role !== 'user') return;
  msgs.pop();
  upsert({ ...convo, messages: msgs });
  await send(lastUser.content);
}
