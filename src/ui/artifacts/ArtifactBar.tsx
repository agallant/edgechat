import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { duplicate, remove } from '../../artifacts/artifacts';
import { cleanTitle, type Artifact } from '../../artifacts/store';
import { BackIcon } from '../icons';
import { closeArtifact, openArtifact } from '../nav';
import type { SaveStatus } from './useArtifact';

/**
 * The top bar of an open artifact: back, the title (edited in place), save status, any extra
 * actions, and a menu with the exports (`children`), Duplicate and Delete.
 */
export function ArtifactBar({
  doc,
  title,
  status,
  flush,
  forget,
  onTitle,
  actions,
  children,
}: {
  doc: Artifact;
  title: () => string;
  status: SaveStatus;
  flush: () => Promise<void>;
  forget: () => void;
  onTitle: (title: string) => void;
  actions?: ComponentChildren;
  children: ComponentChildren;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const closeMenu = () => menu.current?.removeAttribute('open');

  // Close the menu on a tap anywhere outside it.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) closeMenu();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);

  return (
    <header class="topbar doc-bar">
      <button type="button" class="icon-btn" onClick={() => void flush().then(closeArtifact)} aria-label="Back to artifacts">
        <BackIcon />
      </button>
      <label class="sr-only" for="doc-title">
        Title
      </label>
      <input
        id="doc-title"
        class="doc-title"
        defaultValue={doc.title}
        maxLength={120}
        onInput={(e) => onTitle(e.currentTarget.value)}
        onBlur={(e) => (e.currentTarget.value = cleanTitle(e.currentTarget.value))}
      />
      <span class={`doc-status ${status}`} role="status">
        {status === 'saved' ? 'Saved' : status === 'error' ? 'Not saved' : 'Saving…'}
      </span>
      {actions}
      <details class="doc-menu" ref={menu}>
        <summary class="btn small">Export</summary>
        <div class="doc-menu-items" onClick={closeMenu}>
          {children}
          <hr />
          <button
            type="button"
            onClick={() =>
              void flush()
                .then(() => duplicate(doc.id))
                .then((c) => c && openArtifact(c.id))
            }
          >
            Duplicate
          </button>
          <button
            type="button"
            class="danger"
            onClick={() => {
              if (!confirm(`Delete “${title()}” from this device?`)) return;
              forget();
              void remove(doc.id).then(closeArtifact);
            }}
          >
            Delete
          </button>
        </div>
      </details>
    </header>
  );
}
