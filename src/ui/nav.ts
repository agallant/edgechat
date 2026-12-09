import { signal } from '@preact/signals';

export type View = 'chat' | 'models' | 'notes' | 'settings';

function fromHash(): View {
  const h = location.hash.replace('#', '');
  return h === 'models' || h === 'notes' || h === 'settings' ? h : 'chat';
}

/** The current screen, mirrored in the URL hash so the back button/gesture works. */
export const view = signal<View>(fromHash());
export const sidebarOpen = signal(false);

window.addEventListener('hashchange', () => {
  view.value = fromHash();
});

export function go(v: View): void {
  sidebarOpen.value = false;
  if (v === view.value) return;
  if (v === 'chat') {
    // Return to the chat by going back when we got here from it, so history doesn't pile up.
    if (history.state?.edgechatFromChat) history.back();
    else history.replaceState(null, '', location.pathname + location.search);
    view.value = 'chat';
    return;
  }
  const fromChat = view.value === 'chat';
  if (fromChat) history.pushState({ edgechatFromChat: true }, '', `#${v}`);
  else history.replaceState({ edgechatFromChat: history.state?.edgechatFromChat }, '', `#${v}`);
  view.value = v;
}
