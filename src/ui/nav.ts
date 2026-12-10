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

/** Open an artifact in the editor; Back returns to the list. */
export function openArtifact(id: string): void {
  sidebarOpen.value = false;
  const { edgechatBack: back, edgechatArtifact } = navState();
  const url = `#artifacts/${encodeURIComponent(id)}`;
  // From one artifact to another (a copy, a conflict copy): replace it, so Back still leads to
  // the list.
  if (openArtifactId.value !== null && edgechatArtifact) {
    history.replaceState({ edgechatBack: back, edgechatArtifact: true } satisfies NavState, '', url);
  } else {
    history.pushState({ edgechatBack: back && back + 1, edgechatArtifact: true } satisfies NavState, '', url);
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

export function go(v: View): void {
  sidebarOpen.value = false;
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
