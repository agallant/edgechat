import type { ChatMessage } from './store';

/**
 * The reply being written, kept on the device while it streams so it survives the page dying
 * (iOS Safari closes a tab that runs out of memory, and the person may close the app mid-reply).
 * Only one reply streams at a time, so one slot is enough. Kept in localStorage: it's synchronous,
 * so a write can't be lost to a crash halfway through an async save.
 */
export interface Draft {
  conversationId: string;
  message: ChatMessage;
  savedAt: number;
}

const KEY = 'edgechat:reply-draft';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Some private modes throw on access.
    return null;
  }
}

export function readDraft(): Draft | null {
  try {
    const raw: unknown = JSON.parse(storage()?.getItem(KEY) ?? 'null');
    const d = raw as Partial<Draft> | null;
    const m = d?.message;
    if (
      !d ||
      typeof d.conversationId !== 'string' ||
      !m ||
      typeof m.id !== 'string' ||
      m.role !== 'assistant' ||
      typeof m.content !== 'string' ||
      typeof m.createdAt !== 'number'
    ) {
      return null;
    }
    return { conversationId: d.conversationId, message: m, savedAt: typeof d.savedAt === 'number' ? d.savedAt : 0 };
  } catch {
    return null;
  }
}

export function writeDraft(conversationId: string, message: ChatMessage): void {
  // Progress text is only for the live view.
  const meta = { ...message.meta };
  delete meta.status;
  const draft: Draft = { conversationId, message: { ...message, meta }, savedAt: Date.now() };
  try {
    storage()?.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Full or blocked: the reply still streams, it just can't be recovered.
  }
}

/** Remove the draft, but only if it's still the reply `messageId` (a newer one may have replaced it). */
export function clearDraft(messageId: string): void {
  if (readDraft()?.message.id !== messageId) return;
  try {
    storage()?.removeItem(KEY);
  } catch {
    // Nothing to do.
  }
}

const LOCK = 'edgechat-reply';

/**
 * Held by the tab writing a reply, so another tab opening meanwhile doesn't mistake the draft for
 * one a crash left behind. A crashed tab's lock is released with it. Without Web Locks (Safari
 * before 15.4), every draft found at startup counts as left behind.
 */
export function holdReplyLock(): () => void {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return () => undefined;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  locks.request(LOCK, () => held).catch(() => undefined);
  return release;
}

/** Whether a reply is being written in another tab right now. */
export async function replyInProgressElsewhere(): Promise<boolean> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return false;
  try {
    return await locks.request(LOCK, { ifAvailable: true }, (lock) => lock === null);
  } catch {
    return false;
  }
}

/**
 * Saves the streaming reply at most once a `ms`, plus once more with the latest text when writes
 * stop, so a long reply costs a handful of writes rather than one per token.
 */
export class DraftWriter {
  private last = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: ChatMessage | null = null;
  private readonly conversationId: string;
  private readonly ms: number;

  constructor(conversationId: string, ms = 1000) {
    this.conversationId = conversationId;
    this.ms = ms;
  }

  update(message: ChatMessage): void {
    this.pending = message;
    const wait = this.last + this.ms - Date.now();
    if (wait <= 0) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), wait);
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending) return;
    writeDraft(this.conversationId, this.pending);
    this.pending = null;
    this.last = Date.now();
  }

  /** Stop writing: the reply is finished and saved with its chat (or abandoned). */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
