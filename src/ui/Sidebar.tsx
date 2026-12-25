import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { searchChats } from '../chat/search';
import { activeId, conversations, newChat, openConversation, removeConversation } from '../chat/session';
import { BookIcon, ChipIcon, CloseIcon, DocIcon, HelpIcon, NotesIcon, PlusIcon, SettingsIcon, TrashIcon } from './icons';
import { focusMessage, go, sidebarOpen } from './nav';

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This week';
  if (days < 31) return 'This month';
  return 'Older';
}

const DRAWER = '(max-width: 899px)';

/**
 * On narrow screens the sidebar is a modal drawer: focus moves into it, the page behind is inert,
 * Escape closes it, and focus returns to where it was. On wide screens it's plain navigation.
 */
function useDrawerFocus(open: boolean, first: { current: HTMLButtonElement | null }) {
  const [narrow, setNarrow] = useState(() => matchMedia(DRAWER).matches);
  useEffect(() => {
    const mq = matchMedia(DRAWER);
    const onChange = () => {
      setNarrow(mq.matches);
      // Widening (say, rotating a tablet) shows the sidebar as plain navigation: drop the drawer state.
      if (!mq.matches) sidebarOpen.value = false;
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!open || !narrow) return;
    const previous = document.activeElement as HTMLElement | null;
    const main = document.querySelector<HTMLElement>('main.main');
    main?.setAttribute('inert', '');
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') sidebarOpen.value = false;
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      main?.removeAttribute('inert');
      if (previous?.isConnected) previous.focus();
    };
  }, [open, narrow, first]);
}

export function Sidebar() {
  const closeBtn = useRef<HTMLButtonElement>(null);
  useDrawerFocus(sidebarOpen.value, closeBtn);
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const all = conversations.value;
  const hits = useMemo(() => (query.trim() ? searchChats(all, query) : null), [all, query]);
  const open = (id: string, messageId?: string) => {
    openConversation(id);
    focusMessage.value = messageId ? { conversationId: id, messageId } : null;
    go('chat');
  };
  const groups: { label: string; items: typeof conversations.value }[] = [];
  for (const c of all) {
    const label = dayLabel(c.updatedAt);
    const g = groups.at(-1);
    if (g?.label === label) g.items.push(c);
    else groups.push({ label, items: [c] });
  }

  return (
    <>
      <div
        class={`scrim${sidebarOpen.value ? ' show' : ''}`}
        onClick={() => (sidebarOpen.value = false)}
        aria-hidden="true"
      />
      <nav
        class={`sidebar${sidebarOpen.value ? ' open' : ''}`}
        aria-label="Chats"
        onKeyDown={(e) => {
          // Escape clears the search first, wherever focus is in the drawer (a result, say); the next one
          // reaches the document handler and closes the drawer.
          if (e.key === 'Escape' && query) {
            e.stopPropagation();
            setQuery('');
            searchInput.current?.focus();
          }
        }}
      >
        <div class="sidebar-top">
          <span class="brand">
            <img src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" width={28} height={28} />
            EdgeChat
          </span>
          <button
            ref={closeBtn}
            type="button"
            class="icon-btn only-mobile"
            onClick={() => (sidebarOpen.value = false)}
            aria-label="Close menu"
          >
            <CloseIcon />
          </button>
        </div>
        <button
          type="button"
          class="btn new-chat"
          onClick={() => {
            newChat();
            go('chat');
          }}
        >
          <PlusIcon size={18} /> New chat
        </button>
        {(all.length > 0 || query !== '') && (
          <div class="chat-search">
            <input
              type="search"
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
              ref={searchInput}
              placeholder="Search chats"
              aria-label="Search chats"
              enterKeyHint="search"
              autocomplete="off"
              spellcheck={false}
            />
          </div>
        )}
        <div class="chat-list">
          {hits ? (
            <section aria-label="Search results">
              <h2 class="group-label" aria-live="polite">
                {hits.length === 0 ? 'No chats match' : `${hits.length}${hits.length === 50 ? '+' : ''} chat${hits.length === 1 ? '' : 's'}`}
              </h2>
              <ul>
                {hits.map((h) => (
                  <li key={h.conversationId} class={h.conversationId === activeId.value ? 'current' : undefined}>
                    <button type="button" class="chat-link search-hit" onClick={() => open(h.conversationId, h.messageId)}>
                      <span class="hit-title">{h.title}</span>
                      {h.snippet && (
                        <span class="hit-snippet">
                          {h.snippet.before}
                          <mark>{h.snippet.match}</mark>
                          {h.snippet.after}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <>
              {groups.length === 0 && <p class="empty-list">Your chats will appear here. They're saved only on this device.</p>}
              {groups.map((g) => (
                <section key={g.label} aria-label={g.label}>
                  <h2 class="group-label">{g.label}</h2>
                  <ul>
                    {g.items.map((c) => (
                      <li key={c.id} class={c.id === activeId.value ? 'current' : undefined}>
                        <button
                          type="button"
                          class="chat-link"
                          aria-current={c.id === activeId.value ? 'page' : undefined}
                          onClick={() => open(c.id)}
                        >
                          {c.title}
                        </button>
                        <button
                          type="button"
                          class="icon-btn small"
                          aria-label={`Delete chat “${c.title}”`}
                          onClick={() => {
                            if (confirm('Delete this chat?')) void removeConversation(c.id);
                          }}
                        >
                          <TrashIcon size={16} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </>
          )}
        </div>
        <div class="sidebar-bottom">
          <button type="button" class="nav-btn" onClick={() => go('models')}>
            <ChipIcon size={18} /> Models
          </button>
          <button type="button" class="nav-btn" onClick={() => go('artifacts')}>
            <DocIcon size={18} /> Artifacts
          </button>
          <button type="button" class="nav-btn" onClick={() => go('notes')}>
            <NotesIcon size={18} /> Notes
          </button>
          <button type="button" class="nav-btn" onClick={() => go('knowledge')}>
            <BookIcon size={18} /> Knowledge
          </button>
          <button type="button" class="nav-btn" onClick={() => go('help')}>
            <HelpIcon size={18} /> What can I ask?
          </button>
          <button type="button" class="nav-btn" onClick={() => go('settings')}>
            <SettingsIcon size={18} /> Settings
          </button>
        </div>
      </nav>
    </>
  );
}
