import { signal } from '@preact/signals';

export type View = 'chat' | 'models' | 'notes' | 'settings' | 'help';

function fromHash(): View {
  const h = location.hash.replace('#', '');
  return h === 'models' || h === 'notes' || h === 'settings' || h === 'help' ? h : 'chat';
}

/** The current screen, mirrored in the URL hash so the back button/gesture works. */
export const view = signal<View>(fromHash());
export const sidebarOpen = signal(false);

/** Text for the message box from another screen (a help example), with what of it to select. */
export const composeRequest = signal<{ text: string; n: number; start?: number; end?: number } | undefined>(undefined);

/** Open the chat with `text` in the message box, ready to send or finish. */
export function compose(text: string, start?: number, end?: number): void {
  composeRequest.value = { text, n: Date.now(), start, end };
  go('chat');
}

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
