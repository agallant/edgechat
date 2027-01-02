import { askAboutPhoto, confirmVision, DEFAULT_QUESTION, LookStopped, VISION_MODEL_LABEL } from '../vision/vision';
import { computed, signal } from '@preact/signals';
import { allowances, budgetScale, contextCap, lowerBudget, sourceChars } from '../llm/budget';
import { caps, engine, generate, interrupt, loadedModel } from '../llm/engine';
import type { ChatTurn } from '../llm/protocol';
import { excerptAnswer, withContext } from '../onebox/prompt';
import { NoFact } from '../onebox/facts';
import { route, runTool, TOOL_LABELS, type Route, type ToolSettings } from '../onebox/router';
import type { RetrievedContext } from '../onebox/types';
import { searchWikipedia } from '../onebox/wikipedia';
import { collections, searchOffline } from '../zim/collections';
import { usesOffline } from '../zim/mode';
import { detectNotesQuery } from '../notes/intent';
import { notes, searchNotes } from '../notes/notes';
import { settings } from '../settings';
import { systemPromptFor, systemRoom } from './active-prompt';
import { clearDraft, DraftWriter, draftIds, holdReplyLock, ifLeftBehind, readDraft, writeDraft } from './draft';
import {
  appendMessage,
  cleanFolder,
  clearConversations,
  deleteConversation,
  exportFile,
  getConversation,
  listConversations,
  MAX_REMOVED,
  mergeConversations,
  sameOrganization,
  type Chosen,
  saveConversation,
  titleFrom,
  withMessage,
  type ChatMessage,
  type Conversation,
  type ExportFile,
  type MessageMeta,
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

let recoveryDone = false;

let markLoaded: () => void = () => undefined;
/** Settles once the first load from storage has finished, whether or not it worked. */
const firstLoad = new Promise<void>((resolve) => (markLoaded = resolve));

/**
 * Read the chats from storage. A chat whose latest change failed to save, or that changed while
 * the read was running (the read may predate it), keeps its in-memory version (or stays deleted),
 * so a reload, say after an import, can't undo unsaved or newer work. Resolves true when the
 * stored chats were read and applied; false when the read failed, or a delete-all during it made
 * the listing stale.
 */
export async function loadConversations(): Promise<boolean> {
  const started = opCount;
  const clearsBefore = clears;
  try {
    const stored = await listConversations();
    // Everything was deleted while we read: the listing is stale, so keep memory as it is.
    if (clears !== clearsBefore) return false;
    const unsaved = failed.value;
    const mine = (id: string) => unsaved.has(id) || (latestOp.get(id) ?? 0) > started;
    const kept = conversations.value.filter((c) => mine(c.id));
    conversations.value = [...stored.filter((c) => !mine(c.id)), ...kept].sort((a, b) => b.updatedAt - a.updatedAt);
    storageDown.value = false;
    if (!recoveryDone) {
      recoveryDone = true;
      await recoverReplies();
    }
    return true;
  } catch {
    storageDown.value = true;
    return false;
  } finally {
    markLoaded();
  }
}

export const SHORTER = 'EdgeChat will give this model less of the chat at a time on this device from now on.';

export const CUT_OFF =
  'EdgeChat closed before this reply finished. If that keeps happening, the device may be running ' +
  'low on memory: try a smaller model or a new chat.';

/**
 * Put back each reply that was still being written when a page closed or crashed, marked as cut
 * off, so what was written isn't lost and Regenerate can try again. A reply still being written
 * in a tab (this one included) holds its lock and is left alone; the draft is read again under
 * the lock, so its latest text is restored. A draft whose chat is gone, or already has the
 * reply, is dropped.
 */
async function recoverReplies(): Promise<void> {
  restored = null;
  for (const id of draftIds()) await ifLeftBehind(id, () => recoverReply(id)).catch(() => undefined);
  // Open the chat whose reply was cut off, so the person lands where they were rather than on
  // an empty screen, unless they've opened a chat or started a new one meanwhile.
  const cid = (restored as { cid: string } | null)?.cid;
  restored = null;
  if (cid && navigations === 0 && activeId.value === null && conversations.value.some((c) => c.id === cid)) activeId.value = cid;
}

/** The chat of the latest cut-off reply put back by this round of recovery. */
let restored: { cid: string; at: number } | null = null;

function noteRestored(cid: string, reply: ChatMessage, at: number): void {
  if (!reply.meta?.interrupted) return;
  if (!restored || at > restored.at) restored = { cid, at };
}

async function recoverReply(id: string): Promise<void> {
  const draft = readDraft(id);
  if (!draft) return clearDraft(id);
  const cid = draft.conversationId;
  const meta = { ...draft.message.meta };
  delete meta.status;
  // Cut off while the model was writing, and not by the page closing: most likely the tab ran
  // out of memory, so this model gets shorter prompts on this device from now on. Counted once,
  // even if the draft has to wait for another try.
  const model = meta.model;
  let lowered = false;
  if (typeof model === 'string' && model !== '' && !draft.notACrash && (await stillMissing(cid, id))) {
    const before = budgetScale(model);
    lowered = lowerBudget(model) < before;
    writeDraft(cid, draft.message, { savedAt: draft.savedAt, notACrash: true });
  }
  // A finished reply whose chat just failed to save comes back as it was.
  const note = [meta.note, CUT_OFF, lowered ? SHORTER : ''].filter(Boolean).join(' ');
  const reply: ChatMessage = draft.complete
    ? { ...draft.message, meta }
    : { ...draft.message, meta: { ...meta, interrupted: true, note } };
  // This tab has changed the chat since it started (a message sent, a save that failed, a
  // delete): its copy in memory is the newest, so the reply goes there.
  if (latestOp.has(cid) || failed.value.has(cid)) return recoverInMemory(id, cid, reply, draft.savedAt);
  const opsBefore = opCount;
  const clearsBefore = clears;
  // Added to the stored chat in one transaction, so another tab putting back a different reply
  // to the same chat can't overwrite this one, nor this one a reply another tab just stored.
  let stored: Conversation | undefined;
  try {
    stored = await appendMessage(cid, reply, draft.savedAt);
  } catch {
    // Storage refused it: show the reply from memory and save it the usual way, so the failure
    // is reported and the draft stays for the next try.
    if (clears === clearsBefore) recoverInMemory(id, cid, reply, draft.savedAt);
    return;
  }
  // Every chat was deleted meanwhile: the delete ran after this and wins.
  if (!stored || clears !== clearsBefore) return clearDraft(id);
  // Changed in this tab meanwhile (deleted, or saved from a copy without the reply): go by memory.
  if ((latestOp.get(cid) ?? 0) > opsBefore) return recoverInMemory(id, cid, reply, draft.savedAt);
  const others = conversations.value.filter((c) => c.id !== cid);
  conversations.value = [stored, ...others].sort((x, y) => y.updatedAt - x.updatedAt);
  // Only when it was this draft that went in, not a copy of the reply stored before the page closed.
  const put = stored.messages.find((m) => m.id === id);
  if (put) noteRestored(cid, put, draft.savedAt);
  clearDraft(id);
  announce({ type: 'changed', id: cid });
}

/**
 * Whether reply `id` is still missing from chat `cid`. A draft left over from a reply that was
 * stored after all, or from a chat that was deleted, says nothing about memory: it's just dropped.
 */
async function stillMissing(cid: string, id: string): Promise<boolean> {
  const local = latestOp.has(cid) || failed.value.has(cid);
  const c = local ? conversations.value.find((x) => x.id === cid) : await getConversation(cid).catch(() => undefined);
  return !!c && !c.messages.some((m) => m.id === id);
}

function recoverInMemory(id: string, cid: string, reply: ChatMessage, at: number): void {
  const current = conversations.value.find((c) => c.id === cid);
  // Deleted in this tab: the reply goes with it.
  if (!current) return clearDraft(id);
  // The finished reply is here (its save may have failed): the draft stays until it's stored.
  if (current.messages.some((m) => m.id === id)) return;
  // Kept until the chat with the reply is stored, so a failed save can try again next time.
  noteRestored(cid, reply, at);
  save(withMessage(current, reply, at)).then(() => clearDraft(id), () => undefined);
}

function markFailed(id: string, failure: Failure | null): void {
  if ((failed.value.get(id) ?? null) === failure) return;
  const next = new Map(failed.value);
  if (failure) next.set(id, failure);
  else next.delete(id);
  failed.value = next;
}


/** Track a save or delete; the returned promise settles with it. */
function persist(id: string, op: Promise<void>, kind: Failure): Promise<void> {
  const mine = ++opCount;
  latestOp.set(id, mine);
  op.then(
    () => latestOp.get(id) === mine && markFailed(id, null),
    () => latestOp.get(id) === mine && markFailed(id, kind),
  );
  return op;
}

/** Put a chat in memory (newest first) and save it. */
export function upsert(c: Conversation, chosen?: Chosen): void {
  save(c, chosen).catch(() => undefined);
}

/**
 * Put a chat in memory and save it. The save merges with the stored copy, so messages another
 * tab added meanwhile are kept and, once it's stored, shown here too; then other tabs are told.
 */
function save(c: Conversation, chosen?: Chosen): Promise<void> {
  putInMemory(c);
  const stored = saveConversation(c, chosen);
  const done = persist(c.id, stored.then(() => undefined), 'save');
  const mine = opCount;
  stored.then(
    (result) => {
      if (latestOp.get(c.id) !== mine) return;
      takeStored(result);
      announce({ type: 'changed', id: c.id });
    },
    () => undefined,
  );
  return done;
}

function putInMemory(c: Conversation): void {
  const others = conversations.value.filter((x) => x.id !== c.id);
  conversations.value = [c, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Bring a stored copy of a chat into memory, keeping anything memory has that it doesn't. */
function takeStored(stored: Conversation): void {
  const current = conversations.value.find((x) => x.id === stored.id);
  if (!current) return;
  const next = mergeConversations(current, stored);
  const same =
    next.updatedAt === current.updatedAt &&
    sameOrganization(next, current) &&
    sameIds(next.messages.map((m) => m.id), current.messages.map((m) => m.id)) &&
    sameIds(next.removed ?? [], current.removed ?? []);
  if (!same) putInMemory(next);
}

/** Whether two lists hold the same ids in the same order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

// ---- Other tabs ----

/**
 * What one tab tells the others about the chats it stored: one changed (read it again), one was
 * deleted, all were deleted, or many changed at once (an import: read them all again).
 */
export type TabMessage = { type: 'changed'; id: string } | { type: 'deleted'; id: string } | { type: 'cleared' } | { type: 'reload' };

const channel: BroadcastChannel | null =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('edgechat-chats') : null;
channel?.addEventListener('message', (e: MessageEvent) => void onTabMessage(e.data as TabMessage).catch(() => undefined));

function announce(m: TabMessage): void {
  try {
    channel?.postMessage(m);
  } catch {
    // The other tabs catch up when they next load.
  }
}

/** Tell other tabs that chats were imported, so they read them again. */
export function announceImport(): void {
  announce({ type: 'reload' });
}

/** Act on a message from another tab. Exported for tests. */
export async function onTabMessage(m: TabMessage): Promise<void> {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'changed': {
      if (typeof m.id !== 'string') return;
      const clearsBefore = clears;
      const stored = await getConversation(m.id);
      if (!stored || clears !== clearsBefore) return;
      if (conversations.value.some((c) => c.id === m.id)) takeStored(stored);
      // New to this tab, unless this tab deleted it (its delete is the latest word here).
      else if (!latestOp.has(m.id)) putInMemory(stored);
      return;
    }
    case 'deleted':
      if (typeof m.id !== 'string') return;
      if (streaming.value?.conversationId === m.id) cancelReply();
      conversations.value = conversations.value.filter((c) => c.id !== m.id);
      if (activeId.value === m.id) activeId.value = null;
      markFailed(m.id, null);
      return;
    case 'cleared':
      if (streaming.value) cancelReply();
      conversations.value = [];
      activeId.value = null;
      clears++;
      latestOp.clear();
      failed.value = new Map();
      return;
    case 'reload':
      await loadConversations();
      return;
  }
}

/** The person's own moves between chats since the app opened; recovery never overrides one. */
let navigations = 0;

/** Pin a chat or file it in a folder (null takes it out), without moving it in time. */
export function organize(id: string, change: { pinned?: boolean; folder?: string | null }): void {
  const c = conversations.value.find((x) => x.id === id);
  if (!c) return;
  // Later than the choice it replaces here; the save stamps it later than the stored one too.
  const now = Date.now();
  const next: Conversation = { ...c };
  if (change.pinned !== undefined) {
    next.pinnedAt = Math.max(now, (c.pinnedAt ?? 0) + 1);
    if (change.pinned) next.pinned = true;
    else delete next.pinned;
  }
  if (change.folder !== undefined) {
    next.folderAt = Math.max(now, (c.folderAt ?? 0) + 1);
    const name = cleanFolder(change.folder);
    if (name) next.folder = name;
    else delete next.folder;
  }
  upsert(next, { pinned: change.pinned !== undefined, folder: change.folder !== undefined });
}

/** Folder names in use, sorted. */
export function folderNames(list: Conversation[] = conversations.value): string[] {
  return [...new Set(list.map((c) => c.folder).filter((f): f is string => !!f))].sort((a, b) => a.localeCompare(b));
}

export function newChat(): void {
  navigations++;
  if (streaming.value) cancelReply();
  activeId.value = null;
}

export function openConversation(id: string): void {
  navigations++;
  activeId.value = id;
}

export async function removeConversation(id: string): Promise<void> {
  if (streaming.value?.conversationId === id) cancelReply();
  conversations.value = conversations.value.filter((c) => c.id !== id);
  if (activeId.value === id) activeId.value = null;
  const op = persist(id, deleteConversation(id), 'delete');
  const mine = opCount;
  op.then(() => latestOp.get(id) === mine && announce({ type: 'deleted', id }), () => undefined);
}

/**
 * Delete every chat. Memory is cleared first, so a reply that finishes meanwhile finds its chat
 * gone and isn't saved again after the store is wiped. Rejects if the stored copies couldn't be
 * deleted (they would come back on reload), so the caller can say so and offer a retry.
 */
export async function removeAllConversations(): Promise<void> {
  if (streaming.value) cancelReply();
  conversations.value = [];
  activeId.value = null;
  clears++;
  latestOp.clear();
  failed.value = new Map();
  // Even if listing failed at startup, chats may still be stored: always try the clear.
  await clearConversations();
  storageDown.value = false;
  announce({ type: 'cleared' });
}

/**
 * Everything to export, from memory: it holds every chat loaded from storage plus every change
 * since, including any that failed to save. Waits for the first load so an early export isn't empty.
 */
export async function exportChats(): Promise<ExportFile> {
  await firstLoad;
  // Read storage again: another tab may have saved or imported chats this one hasn't reloaded yet.
  // Chats with unsaved or newer changes here keep their in-memory version, as in any reload.
  // The export's own read decides if it's complete, not an earlier one: a failed read, or one a
  // delete-all made stale (that delete may yet fail and leave chats stored), leaves it incomplete.
  exportRead = await loadConversations();
  return exportFile(conversations.value);
}

let exportRead = false;

/** Whether the last exportChats read every stored chat; if not, its file holds only those in memory. */
export function storedChatsRead(): boolean {
  return exportRead;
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

const NO_MODEL =
  'No model is loaded yet, so I can only answer with my built-in tools right now: math, unit ' +
  'conversions, dates and times, dice, weather, exchange rates, definitions and Wikipedia lookups. ' +
  'Choose a model under **Models** to chat about anything.';

/** Aborted by Stop: ends a tool or lookup still in flight, before any generation starts. */
let replyControl: AbortController | null = null;

function cancelReply(): void {
  replyControl?.abort();
  interrupt();
}

class Stopped extends Error {}

/** Settle with `work`, or reject with Stopped as soon as `signal` aborts (the request is then ignored). */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Stopped());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Stopped());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export async function send(text: string, image?: string): Promise<void> {
  const content = text.trim() || (image ? DEFAULT_QUESTION : '');
  if (!content || streaming.value) return;

  const now = Date.now();
  let convo = active.value;
  if (!convo) {
    convo = { id: crypto.randomUUID(), title: titleFrom(content), createdAt: now, updatedAt: now, messages: [] };
    activeId.value = convo.id;
  }
  const user = message('user', content);
  if (image) user.image = image;
  convo = { ...convo, updatedAt: now, messages: [...convo.messages, user] };
  upsert(convo);
  const id = convo.id;

  const reply = message('assistant', '');
  const lock = holdReplyLock(reply.id);
  const draft = new DraftWriter(id, 1000, lock.ready);
  const show = (m: ChatMessage, now = false): Promise<void> => {
    streaming.value = { conversationId: id, message: m };
    if (now) return draft.updateNow(m);
    draft.update(m);
    return Promise.resolve();
  };
  const s = settings.value;
  // A photo is answered by the vision model, whatever the question.
  const routed = image ? null : route(content, lookupTools(s.tools));
  const tool = routed && routed.tool !== 'wikipedia' ? routed : null;
  // Searched whenever notes are on: the search waits for saved notes that are still loading.
  let askNotes = !image && !tool && s.tools.notes;
  const status = tool
    ? `${TOOL_LABELS[tool.tool]}…`
    : askNotes && notes.value.length
      ? 'Searching your notes…'
      : routed
        ? offlineOn()
          ? 'Searching your offline collections…'
          : 'Wikipedia…'
        : undefined;
  show({
    ...reply,
    meta: image
      ? { model: VISION_MODEL_LABEL, status: 'Looking at the picture…' }
      : status
        ? { tool: tool?.tool ?? (askNotes && notes.value.length ? 'notes' : routed?.tool), status }
        : {},
  });
  const control = new AbortController();
  replyControl = control;

  let lookup = routed?.tool === 'wikipedia' ? routed : null;
  /** Why Wikidata couldn't answer, when it couldn't be reached and a lookup stands in. */
  const failed: { message?: string } = {};
  try {
    if (image) {
      await answerAboutPhoto(reply, image, content, show, control.signal);
      return finish();
    }
    if (tool) {
      // A tool answers by itself, with or without a model.
      if (await answerWithTool(reply, tool, control.signal, failed)) return finish();
      // Wikidata had no value: go on as without it, notes first, then a lookup or the model.
      reply.meta = {};
      if (tool.tool === 'facts' && tool.fallback) lookup = { tool: 'wikipedia', query: tool.fallback };
      askNotes = s.tools.notes;
      if (askNotes && notes.value.length) show({ ...reply, meta: { tool: 'notes', status: 'Searching your notes…' } });
    }
    if (askNotes) {
      const explicit = detectNotesQuery(content);
      const hits = await unlessStopped(
        searchNotes(explicit ?? content, { explicit: explicit !== null }),
        control.signal,
      );
      if (hits.length) {
        const ctx: RetrievedContext = {
          tool: 'notes',
          query: explicit ?? content,
          passages: hits.map((h) => ({ title: h.title, text: h.text, url: '#notes' })),
        };
        // One source per passage, so the [n] the model cites matches the list under the answer.
        const sources = hits.map((h) => ({ title: h.title, url: '#notes' }));
        await answerFromContext(reply, ctx, { tool: 'notes', sources }, convo.messages, show, control.signal);
        return finish();
      }
      if (explicit !== null) {
        reply.meta = { tool: 'notes', note: NO_NOTES_MATCH };
        // "What is photosynthesis, according to my notes?" with no match: look the question up
        // instead, saying first that the notes had nothing.
        const asked = route(explicit, lookupTools(s.tools));
        if (asked?.tool === 'wikipedia') lookup = asked;
        else if (asked?.tool === 'facts') {
          // A fact Wikidata holds answers it; otherwise its lookup stands in, as above.
          show({ ...reply, meta: { tool: 'facts', status: `${TOOL_LABELS.facts}…` } });
          if (await answerWithTool(reply, asked, control.signal, failed)) {
            reply.meta = { ...reply.meta, note: NO_NOTES_MATCH };
            return finish();
          }
          reply.meta = { tool: 'notes', note: NO_NOTES_MATCH };
          if (asked.fallback) lookup = { tool: 'wikipedia', query: asked.fallback };
        }
      }
    }
    if (lookup) {
      const notice = reply.meta?.note;
      await answerWithLookup(reply, lookup.query, convo.messages, show, control.signal, notice, failed.message);
    } else if (engine.value.kind === 'ready') {
      await answerWithModel(reply, toTurns(systemPromptFor('chat', { maxChars: systemRoom(budget().prompt) }), convo.messages), show, control.signal);
    } else {
      reply.content = engine.value.kind === 'loading' ? `Your model is still loading. ${NO_MODEL}` : NO_MODEL;
    }
  } catch (err) {
    reply.content ||= streaming.peek()?.message.content ?? '';
    if (err instanceof Stopped) reply.meta = { ...reply.meta, interrupted: true };
    else reply.meta = { ...reply.meta, error: err instanceof Error ? err.message : String(err) };
  }
  finish();

  function finish(): void {
    if (replyControl === control) replyControl = null;
    streaming.value = null;
    // Kept, marked as finished, until the reply is stored: a reload before then restores it
    // without counting it as a crash.
    draft.finish(reply);
    const latest = conversations.value.find((c) => c.id === id);
    // The chat may have been deleted while the reply was being written.
    if (!latest) {
      clearDraft(reply.id);
      return lock.release();
    }
    // The draft stays until the finished reply is stored, so a save that fails can still be
    // recovered. The lock is held until then, so no other tab recovers it meanwhile.
    save({ ...latest, updatedAt: Date.now(), messages: [...latest.messages, reply] })
      .then(() => clearDraft(reply.id), () => undefined)
      .finally(lock.release);
  }
}

/** The vision model's answer about a photo, streamed into the reply. */
async function answerAboutPhoto(
  reply: ChatMessage,
  image: string,
  question: string,
  show: (m: ChatMessage) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  reply.meta = { model: VISION_MODEL_LABEL };
  try {
    await askAboutPhoto(image, question, {
      plainWasm: !!caps.value?.oldSafari,
      signal,
      onToken: (t) => {
        reply.content += t;
        void show({ ...reply, content: reply.content.trimStart() });
      },
    });
    // No speed shown: the time includes reading the picture, which a token rate would misstate.
    reply.content = reply.content.trim();
  } catch (err) {
    if (err instanceof LookStopped) throw new Stopped();
    throw err;
  }
}

export const MODEL_CHANGED = 'The model changed before this reply started. Send your message again to use the new one.';

const NO_NOTES_MATCH = 'Nothing in your notes matched this question.';

/** False when the tool had no answer and the message should go on as if no tool matched. */
async function answerWithTool(
  reply: ChatMessage,
  r: Exclude<Route, { tool: 'wikipedia' }>,
  signal: AbortSignal,
  /** Given the error when Wikidata couldn't be reached and its lookup stands in. */
  failed?: { message?: string },
): Promise<boolean> {
  reply.meta = { tool: r.tool };
  try {
    const answer = await unlessStopped(runTool(r), signal);
    reply.content = answer.markdown;
    reply.meta = { tool: answer.tool, card: answer.card, sources: answer.sources };
  } catch (err) {
    if (err instanceof Stopped) throw err;
    // Wikidata had no value, or couldn't be reached while a lookup can stand in: carry on without it.
    if (r.tool === 'facts' && (err instanceof NoFact || r.fallback)) {
      if (!(err instanceof NoFact) && failed) failed.message = err instanceof Error ? err.message : String(err);
      return false;
    }
    // Offline or a service problem: say so plainly rather than let a model guess at live data.
    reply.content = err instanceof Error ? err.message : String(err);
    reply.meta = { tool: r.tool };
  }
  return true;
}

async function answerWithLookup(
  reply: ChatMessage,
  query: string,
  history: ChatMessage[],
  show: (m: ChatMessage, now?: boolean) => Promise<void>,
  signal: AbortSignal,
  /** Said before anything from Wikipedia, e.g. that nothing in your notes matched. */
  notice?: string,
  /**
   * Why a service that should have answered couldn't (Wikidata offline): when the lookup finds
   * nothing either, that is the reply, rather than a model guessing at a fact without sources.
   */
  failure?: string,
): Promise<void> {
  let ctx: RetrievedContext | null = null;
  let sources: { title: string; url: string }[] | undefined;
  const notes: string[] = [];
  // Searched only when the lookup choice includes them (read once, so the reply is consistent).
  const offline = offlineOn();
  /** Whether Wikipedia was asked: the setting is read again just before, as it can change meanwhile. */
  let askedOnline = false;
  // Named for where the answer can come from: a collection, or Wikipedia when that's on.
  reply.meta = { tool: offline && !settings.value.tools.wikipedia ? 'knowledge' : 'wikipedia' };
  // Offline collections first: when they have the answer, nothing leaves the device.
  if (offline) {
    try {
      const found = await unlessStopped(searchOffline(query, signal), signal);
      if (found.passages.length) {
        ctx = found;
        sources = found.passages.map((p, i) => ({ title: `${p.title} — ${found.from[i]}`, url: p.url }));
      } else if (found.skipped?.length) {
        notes.push(`Nothing in your offline collections for “${query}”, but some couldn’t be read: ${found.skipped.join(', ')}.`);
      } else notes.push(`Nothing in your offline collections for “${query}”.`);
    } catch (err) {
      if (err instanceof Stopped) throw err;
      notes.push(`Offline collections skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // Read now, not before the offline search: Wikipedia may have been switched off meanwhile.
  if (!ctx && settings.value.tools.wikipedia) {
    askedOnline = true;
    try {
      ctx = await unlessStopped(searchWikipedia(query), signal);
      if (!ctx.passages.length) notes.push(`Nothing relevant on Wikipedia for “${query}”.`);
      sources = ctx.passages.map((p) => ({ title: `${p.title} — Wikipedia`, url: p.url }));
    } catch (err) {
      // Stop during the lookup ends the reply here: no generation starts afterwards.
      if (err instanceof Stopped) throw err;
      notes.push(`Wikipedia lookup skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const note = notes.join(' ') || undefined;
  const combined = [notice, note].filter(Boolean).join(' ') || undefined;
  if (failure && !ctx?.passages.length) {
    reply.content = failure;
    reply.meta = { tool: 'facts', note: combined };
    return;
  }
  // Credited to the lookup that answered, else to the last one tried: an offline-only miss
  // never says it asked Wikipedia.
  const tool = ctx?.tool === 'knowledge' || (!ctx && offline && !askedOnline) ? ('knowledge' as const) : ('wikipedia' as const);
  const meta = { tool, sources: sources?.length ? sources : undefined, note: combined };
  await answerFromContext(reply, ctx, meta, history, show, signal);
}

/** Whether factual questions are looked up in offline collections now. */
function offlineOn(): boolean {
  return usesOffline(settings.value, collections.value.length > 0);
}

/** Tool settings for routing: factual questions are looked up when there's anywhere to look. */
function lookupTools(tools: ToolSettings): ToolSettings {
  return offlineOn() ? { ...tools, wikipedia: true } : tools;
}

/** Answer from retrieved passages: with the model when one is loaded, else with an excerpt. */
async function answerFromContext(
  reply: ChatMessage,
  ctx: RetrievedContext | null,
  meta: MessageMeta,
  history: ChatMessage[],
  show: (m: ChatMessage, now?: boolean) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  if (engine.value.kind !== 'ready') {
    const excerpt = ctx ? excerptAnswer(ctx, ctx.tool === 'notes') : null;
    reply.content = excerpt ?? `${meta.note ?? ''}\n\n${NO_MODEL}`.trim();
    reply.meta = { ...meta, note: excerpt ? meta.note : undefined };
    return;
  }
  // Stopped while searching: don't start generating once the search returns.
  if (signal.aborted) throw new Stopped();
  // Small models can garble what they read, so show the note passages as written: each one the
  // model is given, whole and numbered like the sources, so whatever the answer cites is there.
  const quotes = ctx?.tool === 'notes' ? ctx.passages : [];
  const note = quotes
    .map((q, i) => `${quotes.length > 1 ? `[${i + 1}] ` : ''}From “${q.title}”: ${q.text.replace(/\s+/g, ' ').trim()}`)
    .join(' ');
  reply.meta = note ? { ...meta, note } : meta;
  show({ ...reply, meta: { ...reply.meta, status: 'Writing an answer from the sources…' } });
  const turns = toTurns(systemPromptFor('chat', { maxChars: systemRoom(budget().prompt) }), history);
  // Answering from sources wants precision more than variety, and must be free to copy from them.
  const sampling = { temperature: Math.min(settings.value.temperature, 0.3), repetitionPenalty: 1 };
  await answerWithModel(reply, ctx ? withContext(turns, [ctx], sourceChars(budget().prompt)) : turns, show, signal, sampling);
}

/** Tokens the loaded model's prompt and reply may use on this device (0 when no model is loaded). */
export function budget(): { prompt: number; reply: number } {
  const state = engine.value;
  if (state.kind !== 'ready') return { prompt: 0, reply: 0 };
  return allowances({
    contextLimit: state.contextLimit,
    cap: contextCap(caps.value, state.backend),
    maxNewTokens: settings.value.maxNewTokens,
    scale: budgetScale(modelName()),
  });
}

/** The loaded model as replies name it, which is also what its prompt size is kept under. */
function modelName(): string {
  const state = engine.value;
  return loadedModel.value?.name ?? (state.kind === 'ready' ? state.modelId : '');
}

async function answerWithModel(
  reply: ChatMessage,
  turns: ChatTurn[],
  show: (m: ChatMessage, now?: boolean) => Promise<void>,
  signal: AbortSignal,
  sampling: { temperature?: number; repetitionPenalty?: number } = {},
): Promise<void> {
  const state = engine.value;
  if (state.kind !== 'ready') return;
  const s = settings.value;
  const model = modelName();
  const base = { ...reply.meta, model };
  reply.meta = base;
  const { prompt: contextTokens, reply: maxNewTokens } = budget();
  // Written to the draft right away, before the prompt is read, the step most likely to run out
  // of memory, so a crash there counts against this model.
  // Waits for the write (the reply's lock may still be on its way), since reading the prompt
  // can crash the page.
  await show({ ...reply, meta: { ...base, status: streaming.peek()?.message.meta?.status } }, true);
  // Things may have moved on during that wait: Stop pressed (the request isn't queued yet, so
  // interrupting can't reach it), or another model picked, which this budget isn't for.
  if (signal.aborted) throw new Stopped();
  if (engine.value !== state) throw new Error(MODEL_CHANGED);
  try {
    const result = await generate(
      turns,
      {
        maxNewTokens,
        temperature: sampling.temperature ?? s.temperature,
        repetitionPenalty: sampling.repetitionPenalty,
        contextTokens,
      },
      (partial) => void show({ ...reply, content: partial, meta: base }),
    );
    reply.content = result.text.trim();
    reply.meta = { ...base, tokens: result.tokens, seconds: result.seconds, interrupted: result.interrupted };
  } catch (err) {
    reply.content = streaming.value?.message.content ?? '';
    throw err;
  }
}

export function stop(): void {
  cancelReply();
}

/** Drop the last reply and answer the same question again. */
export async function regenerate(): Promise<void> {
  const convo = active.value;
  if (!convo || streaming.value) return;
  const msgs = [...convo.messages];
  const lastReply = msgs.at(-1)?.role === 'assistant' ? msgs.pop() : undefined;
  const lastUser = msgs.pop();
  if (lastUser?.role !== 'user') return;
  // A photo (from an imported backup, say) needs the vision model's yes before the exchange is dropped.
  if (lastUser.image && !confirmVision()) return;
  const dropped = lastReply ? [lastReply.id, lastUser.id] : [lastUser.id];
  // Remembered, so merging with a copy that still has them (stored, or another tab's) doesn't bring them back.
  const removed = [...(convo.removed ?? []), ...dropped].slice(-MAX_REMOVED);
  upsert({ ...convo, messages: msgs, removed });
  await send(lastUser.content, lastUser.image);
}
