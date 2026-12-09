import { useEffect, useRef, useState } from 'preact/hooks';
import { activeId, conversations, newChat, openConversation, removeConversation } from '../chat/session';
import { BookIcon, ChipIcon, CloseIcon, DocIcon, HelpIcon, NotesIcon, PlusIcon, SettingsIcon, TrashIcon } from './icons';
import { go, sidebarOpen } from './nav';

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
  const groups: { label: string; items: typeof conversations.value }[] = [];
  for (const c of conversations.value) {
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
      <nav class={`sidebar${sidebarOpen.value ? ' open' : ''}`} aria-label="Chats">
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
        <div class="chat-list">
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
                      onClick={() => {
                        openConversation(c.id);
                        go('chat');
                      }}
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
