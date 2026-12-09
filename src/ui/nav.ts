import { signal } from '@preact/signals';
import { parseArticleHash, type ArticleRef } from '../zim/search';

export type View = 'chat' | 'models' | 'notes' | 'knowledge' | 'article' | 'settings';

function fromHash(): View {
  const h = location.hash.replace('#', '');
  if (parseArticleHash(h)) return 'article';
  return h === 'models' || h === 'notes' || h === 'knowledge' || h === 'settings' ? h : 'chat';
}

/** The article being shown, when the view is `article`. */
export const article = signal<ArticleRef | null>(parseArticleHash(location.hash));

/** The current screen, mirrored in the URL hash so the back button/gesture works. */
export const view = signal<View>(fromHash());
export const sidebarOpen = signal(false);

window.addEventListener('hashchange', () => {
  article.value = parseArticleHash(location.hash);
  view.value = fromHash();
});

export function go(v: Exclude<View, 'article'>): void {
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
