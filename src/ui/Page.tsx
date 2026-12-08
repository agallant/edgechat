import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { BackIcon } from './icons';
import { go } from './nav';

/** A full-screen secondary page (Models, Settings) with a back button. */
export function Page({ title, children }: { title: string; children: ComponentChildren }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div class="page">
      <header class="topbar">
        <button type="button" class="icon-btn" onClick={() => go('chat')} aria-label="Back to chat">
          <BackIcon />
        </button>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
      </header>
      <div class="page-body">{children}</div>
    </div>
  );
}
