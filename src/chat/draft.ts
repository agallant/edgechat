import type { ChatMessage } from './store';

/**
 * A reply being written, kept on the device while it streams so it survives the page dying
 * (iOS Safari closes a tab that runs out of memory, and the person may close the app mid-reply).
 * Each reply has its own slot, so replies written in two tabs at once can't replace or remove
 * each other's. Kept in localStorage: it's synchronous, so a write can't be lost to a crash
 * halfway through an async save.
 */
export interface Draft {
  conversationId: string;
  message: ChatMessage;
  savedAt: number;
  /**
   * Set when the reply can't have been cut off by the page running out of memory: the page was
   * closed or hidden for good while it was being written (`pagehide`), or recovery already
   * counted it.
   */
  notACrash?: boolean;
  /** The reply was finished; only storing its chat failed. Recovered as it is, not as cut off. */
  complete?: boolean;
}

const PREFIX = 'edgechat:reply-draft:';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Some private modes throw on access.
    return null;
  }
}

function parse(raw: string | null, messageId: string): Draft | null {
  try {
    const d = JSON.parse(raw ?? 'null') as Partial<Draft> | null;
    const m = d?.message;
    if (
      !d ||
      typeof d.conversationId !== 'string' ||
      !m ||
      m.id !== messageId ||
      m.role !== 'assistant' ||
      typeof m.content !== 'string' ||
      typeof m.createdAt !== 'number'
    ) {
      return null;
    }
    return {
      conversationId: d.conversationId,
      message: m,
      savedAt: typeof d.savedAt === 'number' ? d.savedAt : 0,
      ...(d.notACrash === true ? { notACrash: true } : {}),
      ...(d.complete === true ? { complete: true } : {}),
    };
  } catch {
    return null;
  }
}

/** The latest saved copy of reply `messageId`, if there is one. */
export function readDraft(messageId: string): Draft | null {
  try {
    return parse(storage()?.getItem(PREFIX + messageId) ?? null, messageId);
  } catch {
    return null;
  }
}

/** The ids of every reply with a draft on this device. */
export function draftIds(): string[] {
  const s = storage();
  if (!s) return [];
  try {
    const ids: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const key = s.key(i);
      if (key?.startsWith(PREFIX)) ids.push(key.slice(PREFIX.length));
    }
    return ids;
  } catch {
    return [];
  }
}

export function writeDraft(
  conversationId: string,
  message: ChatMessage,
  opts: { savedAt?: number; notACrash?: boolean; complete?: boolean } = {},
): void {
  // Progress text is only for the live view.
  const meta = { ...message.meta };
  delete meta.status;
  const draft: Draft = {
    conversationId,
    message: { ...message, meta },
    savedAt: opts.savedAt ?? Date.now(),
    ...(opts.notACrash || opts.complete ? { notACrash: true } : {}),
    ...(opts.complete ? { complete: true } : {}),
  };
  try {
    storage()?.setItem(PREFIX + message.id, JSON.stringify(draft));
  } catch {
    // Full or blocked: the reply still streams, it just can't be recovered.
  }
}

/** Remove reply `messageId`'s draft (and only that one). */
export function clearDraft(messageId: string): void {
  try {
    storage()?.removeItem(PREFIX + messageId);
  } catch {
    // Nothing to do.
  }
}

const LOCK = 'edgechat-reply:';

function webLocks(): LockManager | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.locks;
}

/**
 * Held by the tab writing reply `messageId` until the finished reply is stored, so no other tab
 * mistakes its draft for one a crash left behind. A crashed tab's locks are released with it.
 * `ready` settles once the lock is held: write no draft before then, or another tab could find
 * the draft with its lock still free. Without Web Locks (Safari before 15.4) `ready` settles at
 * once, and every draft found at startup counts as left behind.
 */
export function holdReplyLock(messageId: string): { ready: Promise<void>; release: () => void } {
  const locks = webLocks();
  if (!locks) return { ready: Promise.resolve(), release: () => undefined };
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const ready = new Promise<void>((granted) => {
    locks
      .request(LOCK + messageId, () => {
        granted();
        return held;
      })
      // No lock to be had: write drafts anyway rather than lose the reply to a crash.
      .catch(() => granted());
  });
  return { ready, release };
}

/**
 * Run `recover` for reply `messageId` if no tab is writing it, holding its lock meanwhile so
 * two tabs can't recover it at once. Returns false when it's being written elsewhere.
 */
export async function ifLeftBehind(messageId: string, recover: () => Promise<void>): Promise<boolean> {
  const locks = webLocks();
  if (!locks) {
    await recover();
    return true;
  }
  return locks.request(LOCK + messageId, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await recover();
    return true;
  });
}

/**
 * Saves the streaming reply at most once a `ms`, plus once more with the latest text when writes
 * stop, so a long reply costs a handful of writes rather than one per token.
 */
/** Writers with a reply still streaming, so `pagehide` can mark their drafts. */
const open = new Set<DraftWriter>();
let listening = false;

function listenForPageHide(): void {
  if (listening || typeof addEventListener !== 'function') return;
  listening = true;
  // Fired when the page is closed, reloaded or put away by the browser, but not when it's
  // killed for using too much memory: a draft written here wasn't cut off by a crash. A page
  // that comes back from the back/forward cache writes over it with its next update.
  addEventListener('pagehide', () => {
    for (const w of open) w.pageHidden();
  });
}

export class DraftWriter {
  private last = 0;
  private latest: ChatMessage | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: ChatMessage | null = null;
  private readonly conversationId: string;
  private readonly ms: number;
  private started = false;
  private closed = false;
  private readonly ready: Promise<void>;

  /** Writes start once `ready` settles (the reply's lock is held); updates before then wait. */
  constructor(conversationId: string, ms = 1000, ready?: Promise<void>) {
    this.conversationId = conversationId;
    this.ms = ms;
    open.add(this);
    listenForPageHide();
    this.ready = ready ?? Promise.resolve();
    if (!ready) {
      this.started = true;
      return;
    }
    void ready.then(() => {
      this.started = true;
      if (!this.closed && this.pending) this.flush();
    });
  }

  update(message: ChatMessage): void {
    this.pending = message;
    this.latest = message;
    if (!this.started) return;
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

  /** The page is going away: save the latest text, marked as not cut off by a crash. */
  pageHidden(): void {
    if (this.closed || !this.started || !this.latest) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    writeDraft(this.conversationId, this.latest, { notACrash: true });
    this.last = Date.now();
  }

  /**
   * Save `message` now, without the once-a-`ms` wait (still only once the lock is held). The
   * promise settles once it's written, so a step that might crash the page can wait for it.
   */
  async updateNow(message: ChatMessage): Promise<void> {
    this.update(message);
    if (this.started && !this.closed) this.flush();
    await this.ready.catch(() => undefined);
    if (!this.closed && this.pending) this.flush();
  }

  /**
   * The reply is finished, not cut off: if a draft was written, it now holds the final reply,
   * marked as not a crash, and stays until the chat with the reply is stored.
   */
  finish(message: ChatMessage): void {
    if (this.started && !this.closed && this.last) writeDraft(this.conversationId, message, { complete: true });
    this.close();
  }

  /** Stop writing: the reply is finished and saved with its chat (or abandoned). */
  close(): void {
    open.delete(this);
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
