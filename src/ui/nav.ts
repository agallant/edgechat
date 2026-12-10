import { signal } from '@preact/signals';

export type View = 'chat' | 'models' | 'notes' | 'settings' | 'artifacts';

function fromHash(): View {
  const h = location.hash.replace('#', '');
  if (h === 'artifacts' || h.startsWith('artifacts/')) return 'artifacts';
  return h === 'models' || h === 'notes' || h === 'settings' ? h : 'chat';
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
export const sidebarOpen = signal(false);

window.addEventListener('hashchange', () => {
  view.value = fromHash();
  openArtifactId.value = artifactFromHash();
});

/** Open an artifact in the editor; Back returns to the list. */
export function openArtifact(id: string): void {
  sidebarOpen.value = false;
  const state = { edgechatFromChat: history.state?.edgechatFromChat, edgechatArtifact: true };
  const url = `#artifacts/${encodeURIComponent(id)}`;
  // From one artifact to another (a copy, slides made from a document): replace it, so Back
  // still leads to the list.
  if (openArtifactId.value !== null && history.state?.edgechatArtifact) history.replaceState(state, '', url);
  else history.pushState(state, '', url);
  view.value = 'artifacts';
  openArtifactId.value = id;
}

/** Back to the artifacts list from an open artifact. */
export function closeArtifact(): void {
  if (openArtifactId.value === null) return;
  // Opened from the list: go back to it. Opened from a link or a reload: there's no list behind.
  if (history.state?.edgechatArtifact) {
    history.back();
    return;
  }
  history.replaceState({ edgechatFromChat: history.state?.edgechatFromChat }, '', '#artifacts');
  openArtifactId.value = null;
}

export function go(v: View): void {
  sidebarOpen.value = false;
  if (v === view.value) return;
  if (v === 'chat') {
    // Return to the chat by going back when we got here from it, so history doesn't pile up.
    // From an artifact opened from the list, the chat is two entries back.
    if (history.state?.edgechatFromChat) history.go(history.state?.edgechatArtifact ? -2 : -1);
    else history.replaceState(null, '', location.pathname + location.search);
    openArtifactId.value = null;
    view.value = 'chat';
    return;
  }
  openArtifactId.value = null;
  const fromChat = view.value === 'chat';
  if (fromChat) history.pushState({ edgechatFromChat: true }, '', `#${v}`);
  else history.replaceState({ edgechatFromChat: history.state?.edgechatFromChat }, '', `#${v}`);
  view.value = v;
}
