import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { searchChats } from '../chat/search';
import { activeId, conversations, folderNames, newChat, openConversation, organize, removeConversation } from '../chat/session';
import type { Conversation } from '../chat/store';
import { BookIcon, ChipIcon, CloseIcon, DocIcon, FolderIcon, HelpIcon, MoreIcon, NotesIcon, PinIcon, PlusIcon, SettingsIcon, TrashIcon } from './icons';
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

/** Folders the person collapsed, kept on the device. */
const CLOSED_KEY = 'edgechat:closed-folders';
function readClosed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** One chat in the list, with its actions (pin, file, delete) behind a "more" button. */
function ChatRow({ chat, onOpen, onFile }: { chat: Conversation; onOpen: (id: string) => void; onFile: (c: Conversation) => void }) {
  const [menu, setMenu] = useState(false);
  const current = chat.id === activeId.value;
  return (
    <li class={`${current ? 'current' : ''}${menu ? ' menu-open' : ''}` || undefined}>
      <div class="chat-row">
        <button type="button" class="chat-link" aria-current={current ? 'page' : undefined} onClick={() => onOpen(chat.id)}>
          {chat.pinned && <PinIcon size={14} class="pin-mark" />}
          {chat.title}
        </button>
        <button
          type="button"
          class="icon-btn small"
          aria-label={`Actions for chat “${chat.title}”`}
          aria-expanded={menu}
          onClick={() => setMenu((v) => !v)}
        >
          <MoreIcon size={18} />
        </button>
      </div>
      {menu && (
        <div class="chat-actions" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setMenu(false))}>
          <button
            type="button"
            class="btn small"
            onClick={() => {
              organize(chat.id, { pinned: !chat.pinned });
              setMenu(false);
            }}
          >
            <PinIcon size={16} /> {chat.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            class="btn small"
            onClick={() => {
              onFile(chat);
              setMenu(false);
            }}
          >
            <FolderIcon size={16} /> {chat.folder ? 'Move' : 'Folder'}
          </button>
          <button
            type="button"
            class="btn small danger"
            onClick={() => {
              if (confirm('Delete this chat?')) void removeConversation(chat.id);
              setMenu(false);
            }}
          >
            <TrashIcon size={16} /> Delete
          </button>
        </div>
      )}
    </li>
  );
}

/** Choose a folder for a chat: one already in use, a new one, or none. */
function FolderDialog({ chat, onClose }: { chat: Conversation; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const existing = folderNames();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const choose = (folder: string | null) => {
    organize(chat.id, { folder });
    ref.current?.close();
  };
  return (
    <dialog
      ref={ref}
      class="folder-dialog"
      aria-labelledby="folder-title"
      onClose={onClose}
      // Escape closes the dialog only, not the drawer behind it.
      onKeyDown={(e) => e.key === 'Escape' && e.stopPropagation()}
    >
      <h2 id="folder-title">Folder for “{chat.title}”</h2>
      {existing.length > 0 && (
        <ul class="folder-choices">
          {existing.map((f) => (
            <li key={f}>
              <button type="button" class="btn" aria-pressed={chat.folder === f} onClick={() => choose(f)}>
                <FolderIcon size={16} /> {f}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        class="new-folder"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) choose(name);
        }}
      >
        <label>
          New folder
          <input type="text" value={name} maxLength={60} onInput={(e) => setName(e.currentTarget.value)} enterKeyHint="done" />
        </label>
        <button type="submit" class="btn primary" disabled={!name.trim()}>
          Add
        </button>
      </form>
      <div class="dialog-actions">
        {chat.folder && (
          <button type="button" class="btn" onClick={() => choose(null)}>
            Take out of “{chat.folder}”
          </button>
        )}
        <button type="button" class="btn" onClick={() => ref.current?.close()}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}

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
  const [filing, setFiling] = useState<Conversation | null>(null);
  const [closed, setClosed] = useState<string[]>(readClosed);
  const toggleFolder = (name: string, isOpen: boolean) => {
    const next = isOpen ? closed.filter((n) => n !== name) : [...new Set([...closed, name])];
    if (next.length === closed.length && next.every((n) => closed.includes(n))) return;
    setClosed(next);
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify(next));
    } catch {
      // Not kept across reloads, then.
    }
  };
  const open = (id: string, messageId?: string) => {
    openConversation(id);
    focusMessage.value = messageId ? { conversationId: id, messageId } : null;
    go('chat');
  };
  const pinned = all.filter((c) => c.pinned);
  const folders = folderNames(all)
    .map((name) => ({ name, items: all.filter((c) => !c.pinned && c.folder === name) }))
    .filter((f) => f.items.length);
  const groups: { label: string; items: Conversation[] }[] = [];
  for (const c of all) {
    if (c.pinned || c.folder) continue;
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
              {all.length === 0 && <p class="empty-list">Your chats will appear here. They're saved only on this device.</p>}
              {pinned.length > 0 && (
                <section aria-label="Pinned">
                  <h2 class="group-label">Pinned</h2>
                  <ul>
                    {pinned.map((c) => (
                      <ChatRow key={c.id} chat={c} onOpen={open} onFile={setFiling} />
                    ))}
                  </ul>
                </section>
              )}
              {folders.map((f) => (
                <details
                  key={f.name}
                  class="folder"
                  open={!closed.includes(f.name)}
                  onToggle={(e) => toggleFolder(f.name, (e.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary>
                    <FolderIcon size={16} />
                    <span class="folder-name">{f.name}</span>
                    <span class="folder-count">{f.items.length}</span>
                  </summary>
                  <ul>
                    {f.items.map((c) => (
                      <ChatRow key={c.id} chat={c} onOpen={open} onFile={setFiling} />
                    ))}
                  </ul>
                </details>
              ))}
              {groups.map((g) => (
                <section key={g.label} aria-label={g.label}>
                  <h2 class="group-label">{g.label}</h2>
                  <ul>
                    {g.items.map((c) => (
                      <ChatRow key={c.id} chat={c} onOpen={open} onFile={setFiling} />
                    ))}
                  </ul>
                </section>
              ))}
            </>
          )}
        </div>
        {filing && <FolderDialog chat={filing} onClose={() => setFiling(null)} />}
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
