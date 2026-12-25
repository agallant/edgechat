import { signal } from '@preact/signals';
import { parseArticleHash, type ArticleRef } from '../zim/search';

export type View = 'chat' | 'models' | 'notes' | 'knowledge' | 'article' | 'settings' | 'artifacts' | 'help';

function fromHash(): View {
  const h = location.hash.replace('#', '');
  if (parseArticleHash(h)) return 'article';
  if (h === 'artifacts' || h.startsWith('artifacts/')) return 'artifacts';
  return h === 'models' || h === 'notes' || h === 'knowledge' || h === 'settings' || h === 'help' ? h : 'chat';
}

/** The artifact open in the editor (`#artifacts/<id>`), or null for the list. */
function artifactFromHash(): string | null {
  const m = /^#artifacts\/(.+)$/.exec(location.hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1] ?? '');
  } catch {
    return null;
  }
}

/** The current screen, mirrored in the URL hash so the back button/gesture works. */
export const view = signal<View>(fromHash());
export const openArtifactId = signal<string | null>(artifactFromHash());
/** The article being shown, when the view is `article`. */
export const article = signal<ArticleRef | null>(parseArticleHash(location.hash));
export const sidebarOpen = signal(false);
/** A message to scroll to and highlight once its chat is showing, as when opening a search result. */
export const focusMessage = signal<{ conversationId: string; messageId: string } | null>(null);

/**
 * Asked before an open document is left, so its last edits are saved first: false keeps it open
 * (its save failed, and the editor says so). Set by the document view while it's open.
 */
let leaveGuard: (() => Promise<boolean>) | null = null;

export function setLeaveGuard(guard: () => Promise<boolean>): () => void {
  leaveGuard = guard;
  return () => {
    if (leaveGuard === guard) leaveGuard = null;
  };
}

function mayLeave(): Promise<boolean> {
  return openArtifactId.value === null || !leaveGuard ? Promise.resolve(true) : leaveGuard();
}

/**
 * Counts navigation requests. One that waits for the document to save goes ahead only if no
 * other came after it, so a slow save can't apply an old route over a newer one.
 */
let navSeq = 0;

/** The URL of an open document. */
const docHash = (id: string) => `#artifacts/${encodeURIComponent(id)}`;

/** Text for the message box from another screen (a help example), with what of it to select. */
export const composeRequest = signal<{ text: string; n: number; start?: number; end?: number } | undefined>(undefined);

/** Open the chat with `text` in the message box, ready to send or finish. */
export function compose(text: string, start?: number, end?: number): void {
  composeRequest.value = { text, n: Date.now(), start, end };
  go('chat');
}

window.addEventListener('hashchange', () => {
  const n = ++navSeq;
  const v = fromHash();
  const id = artifactFromHash();
  if (v !== 'chat' || id !== null) focusMessage.value = null;
  const ref = parseArticleHash(location.hash);
  const apply = () => {
    article.value = ref;
    view.value = v;
    openArtifactId.value = id;
  };
  const open = openArtifactId.value;
  if (open === null || id === open) return apply();
  // The browser's back or forward left an open document: save it first, and if that fails,
  // return to it rather than lose the edits.
  void mayLeave().then((ok) => {
    if (n !== navSeq) return;
    if (ok) apply();
    else stayOnDocument();
  });
});

/**
 * History entries carry how many steps back the chat is (`edgechatBack`), so returning to it
 * goes back instead of piling up entries, whatever screens were opened in between, and whether
 * the entry before is the artifacts list (`edgechatArtifact`).
 */
interface NavState {
  edgechatBack?: number;
  edgechatArtifact?: boolean;
}

function navState(): NavState {
  const s: unknown = history.state;
  if (!s || typeof s !== 'object') return {};
  const { edgechatBack, edgechatArtifact } = s as NavState;
  return {
    edgechatBack: typeof edgechatBack === 'number' && edgechatBack > 0 ? edgechatBack : undefined,
    edgechatArtifact: edgechatArtifact === true || undefined,
  };
}

/**
 * Put a document on top of the current history entry, with what's behind it worked out from
 * that entry: how far back the chat is, and whether the entry is the artifacts list.
 */
function pushDocument(id: string): void {
  const { edgechatBack: back } = navState();
  const here = fromHash();
  history.pushState(
    {
      edgechatBack: back ? back + 1 : here === 'chat' ? 1 : undefined,
      edgechatArtifact: (here === 'artifacts' && artifactFromHash() === null) || undefined,
    } satisfies NavState,
    '',
    docHash(id),
  );
}

/**
 * The latest way out of the open document was refused (its save failed): if the browser has
 * already moved off it, bring its URL back, so the URL names what's on screen.
 */
function stayOnDocument(): void {
  const open = openArtifactId.value;
  if (open !== null && location.hash !== docHash(open)) pushDocument(open);
}

/** Open an artifact in the editor; Back returns to the list. */
/**
 * Whether nothing has navigated since this was called: work that opens what it made when it's
 * done checks it first, so a tap elsewhere in the meantime isn't overridden.
 */
export function stillHere(): () => boolean {
  const n = navSeq;
  const v = view.value;
  const a = openArtifactId.value;
  return () => n === navSeq && view.value === v && openArtifactId.value === a;
}

export function openArtifact(id: string): void {
  sidebarOpen.value = false;
  navSeq++;
  // Any pending jump to a search result is superseded (a conflict copy opened while leaving a document, say).
  focusMessage.value = null;
  const { edgechatBack: back, edgechatArtifact } = navState();
  const open = openArtifactId.value;
  const url = docHash(id);
  // From one artifact to another (a copy, a conflict copy, slides made from a document): replace it, keeping what's behind it,
  // so Back to artifacts still leads to the list, whether the first was opened from it or a link.
  if (open !== null && location.hash === docHash(open)) {
    history.replaceState({ edgechatBack: back, edgechatArtifact } satisfies NavState, '', url);
  } else {
    // From the list, or a conflict copy made while Back was leaving a document: the entry here
    // (the list) stays, and the document goes on top of it.
    pushDocument(id);
  }
  view.value = 'artifacts';
  openArtifactId.value = id;
}

/** Back to the artifacts list from an open artifact. */
export function closeArtifact(): void {
  if (openArtifactId.value === null) return;
  const { edgechatBack, edgechatArtifact } = navState();
  // Opened from the list: go back to it. Opened from a link or a reload: there's no list behind.
  if (edgechatArtifact) {
    history.back();
    return;
  }
  history.replaceState({ edgechatBack } satisfies NavState, '', '#artifacts');
  openArtifactId.value = null;
}

export function go(v: Exclude<View, 'article'>): void {
  sidebarOpen.value = false;
  const n = ++navSeq;
  // A pending jump to a search result belongs to the chat navigation that set it: any other navigation
  // (here, the browser's back or forward, or an artifact opening) supersedes it.
  if (v !== 'chat') focusMessage.value = null;
  if (openArtifactId.value === null) return move(v);
  // Leaving an open document: only once it's saved. Artifacts goes back to the list.
  void mayLeave().then((ok) => {
    if (n !== navSeq) return;
    if (!ok) {
      // The search hit that asked for this chat doesn't apply any more.
      focusMessage.value = null;
      return stayOnDocument();
    }
    if (v === 'artifacts') closeArtifact();
    else move(v);
  });
}

function move(v: View): void {
  if (v === view.value) return;
  const { edgechatBack } = navState();
  if (v === 'chat') {
    // Return to the chat by going back when we got here from it, so history doesn't pile up.
    if (edgechatBack) history.go(-edgechatBack);
    else history.replaceState(null, '', location.pathname + location.search);
    openArtifactId.value = null;
    view.value = 'chat';
    return;
  }
  openArtifactId.value = null;
  if (view.value === 'chat') history.pushState({ edgechatBack: 1 } satisfies NavState, '', `#${v}`);
  else history.replaceState({ edgechatBack } satisfies NavState, '', `#${v}`);
  view.value = v;
}
