import { useEffect, useRef, useState } from 'preact/hooks';
import { downloadBlob, downloadText, escapeHtml, fileName } from '../artifacts/export';
import { countSlides, slideIndexAt } from '../artifacts/slides';
import { ArtifactBar } from './artifacts/ArtifactBar';
import type { RenderedDeck } from './artifacts/marp';
import { useArtifact } from './artifacts/useArtifact';
import { BackIcon } from './icons';
import { closeArtifact } from './nav';
import { WriteHelp, type WriteTarget } from './WriteHelp';

interface SlideAnchor {
  value: string;
  from: number;
  to: number;
  /** Where the slide ends. */
  slideEnd: number;
}

type Marp = typeof import('./artifacts/marp');

const WIDE = '(min-width: 900px)';

const RENDER_DELAY = 250;

/** A slide deck: Marp Markdown on one side, the slides on the other (or one at a time on a phone). */
export function SlidesView({ id }: { id: string }) {
  const { doc, status, message, setMessage, version, latest, change, flush, deleteIt } = useArtifact(id);
  const [pane, setPane] = useState<'edit' | 'preview'>('edit');
  // From this width the editor and the slides show side by side (see .slides-modes in styles.css).
  const [wide, setWide] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(WIDE).matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia(WIDE);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [marp, setMarp] = useState<Marp | null>(null);
  const [deck, setDeck] = useState<RenderedDeck | null>(null);
  /** The deck being presented, rendered when Present was pressed, and the slide to start on. */
  const [presenting, setPresenting] = useState<{ deck: RenderedDeck; start: number } | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);

  /**
   * Writing help sees only the slide the cursor is on, as the renderer splits the deck, so it waits
   * for the renderer; new bullets go on the next line.
   */
  const target: WriteTarget<SlideAnchor> = {
    context: () => {
      const t = text.current;
      if (!t || !marp) return null;
      const { value } = t;
      let { selectionStart: s, selectionEnd: e } = t;
      while (s < e && /\s/.test(value[s] ?? '')) s++;
      while (e > s && /\s/.test(value[e - 1] ?? '')) e--;
      const ranges = marp.renderedSlideRanges(value);
      const [from, to] = ranges[slideIndexAt(value, s, ranges)] ?? [0, value.length];
      // A selection across slides, or in the front matter, isn't one slide's text; nor is code, or part of it.
      if (s < from || e > to || marp.touchesRenderedCode(value, s, e)) return null;
      const selected = value.slice(s, e);
      const heading = (s === 0 || value[s - 1] === '\n') && /^#{1,6}\s/.test(selected);
      return {
        ctx: {
          kind: 'slides',
          before: value.slice(Math.max(from, 0), Math.max(s, from)),
          selected,
          after: value.slice(e, to),
          inline: !selected.includes('\n') && !heading,
        },
        anchor: { value, from: s, to: e, slideEnd: to },
      };
    },
    apply: (anchor, insert, inline) => {
      const t = text.current;
      if (!t || t.value !== anchor.value) return false;
      let { from, to } = anchor;
      let put = insert;
      if (from === to && !inline) {
        // New bullets go where they leave the rest of the slide as it was.
        const at = marp?.placeBullets(anchor.value, from, anchor.slideEnd, insert);
        if (!at) return "There's no place on this slide for these bullets that keeps the rest of it as it is.";
        [from, to, put] = [at.from, at.to, at.text];
      }
      t.focus();
      t.setSelectionRange(from, to);
      if (!document.execCommand('insertText', false, put)) {
        t.setRangeText(put, from, to, 'end');
        change({ content: t.value });
      }
      return true;
    },
    changed: (anchor) => text.current?.value !== anchor.value,
  };

  useEffect(() => {
    import('./artifacts/marp').then(setMarp, () => setMessage("The slide renderer couldn't load. Your Markdown is safe; try reloading."));
  }, []);

  // Render after a short pause in typing.
  useEffect(() => {
    if (!marp || !doc) return;
    const t = setTimeout(() => {
      try {
        setDeck(marp.renderDeck(latest.current?.content ?? ''));
      } catch {
        // Keep the last good render while the Markdown is mid-edit.
      }
    }, version ? RENDER_DELAY : 0);
    return () => clearTimeout(t);
  }, [marp, doc?.id, version]);

  useEffect(() => {
    const host = preview.current;
    if (!marp || !deck || !host) return;
    marp.mountDeck(host, deck);
    return marp.guardLinks(host);
  }, [marp, deck, pane]);

  if (doc === undefined) return <div class="page" />;
  if (doc === null) {
    return (
      <div class="page">
        <header class="topbar">
          <button type="button" class="icon-btn" onClick={closeArtifact} aria-label="Back to artifacts">
            <BackIcon />
          </button>
          <h1>Not found</h1>
        </header>
        <div class="page-body">
          <p class="hint">These slides aren’t on this device. They may have been deleted, or made on another device.</p>
        </div>
      </div>
    );
  }

  const current = () => latest.current ?? doc;
  // The renderer's own count once it has drawn the deck; until then, the same rules read from the text.
  const count = deck ? Math.max(1, deck.notes.length) : countSlides(current().content);

  const exportAs = (kind: 'md' | 'html' | 'pdf' | 'pptx') => {
    const a = current();
    if (kind === 'md') return downloadText(fileName(a.title, 'md'), a.content, 'text/markdown;charset=utf-8');
    if (kind === 'pptx') {
      import('../artifacts/pptx')
        .then(({ toPptx }) => toPptx(a.title, a.content))
        .then(
          (blob) => downloadBlob(fileName(a.title, 'pptx'), blob),
          () => setMessage('The PowerPoint file couldn’t be made. Try again, or export as PDF.'),
        );
      return;
    }
    if (!marp) return setMessage('The slide renderer is still loading. Try again in a moment.');
    const rendered = marp.renderDeck(a.content);
    if (kind === 'html') return downloadText(fileName(a.title, 'html'), marp.deckPage(a.title, rendered, escapeHtml), 'text/html;charset=utf-8');
    marp.printDeck(a.title, rendered);
  };

  const present = () => {
    if (!marp) return;
    // What's in the editor now, not the last render, which can be a moment behind.
    let shown: RenderedDeck;
    try {
      shown = marp.renderDeck(current().content);
    } catch {
      if (!deck) return;
      shown = deck;
    }
    const total = Math.max(1, shown.notes.length);
    // From the slide the cursor is on, when editing.
    const t = text.current;
    let from = 0;
    if (t && pane === 'edit') {
      const before = t.value.slice(0, t.selectionStart);
      try {
        from = marp.renderDeck(before).notes.length - 1;
      } catch {
        from = countSlides(before) - 1;
      }
    }
    setPresenting({ deck: shown, start: Math.min(Math.max(0, from), total - 1) });
  };

  return (
    <div class="page doc-page slides-page">
      <ArtifactBar
        doc={doc}
        status={status}
        flush={flush}
        onDelete={() => void deleteIt(current().title)}
        onError={setMessage}
        onTitle={(title) => change({ title })}
        actions={
          <button type="button" class="btn small primary" onClick={present} disabled={!deck}>
            Present
          </button>
        }
      >
        <button type="button" onClick={() => exportAs('md')}>
          Marp Markdown (.md)
        </button>
        <button type="button" onClick={() => exportAs('html')}>
          Web page (.html)
        </button>
        <button type="button" onClick={() => exportAs('pdf')}>
          PDF (print)…
        </button>
        <button type="button" onClick={() => exportAs('pptx')}>
          PowerPoint (.pptx)
        </button>
      </ArtifactBar>
      <div class="doc-modes slides-modes" role="group" aria-label="View">
        <button type="button" aria-pressed={pane === 'edit'} onClick={() => setPane('edit')}>
          Markdown
        </button>
        <button type="button" aria-pressed={pane === 'preview'} onClick={() => setPane('preview')}>
          Slides ({count})
        </button>
      </div>
      {message && (
        <p class="doc-message" role="alert">
          {message}{' '}
          <button type="button" class="link-btn inline" onClick={() => setMessage(null)}>
            Dismiss
          </button>
        </p>
      )}
      <div class={`page-body slides-body show-${pane}`}>
        <div class="slides-edit">
          <label class="sr-only" for="slides-md">
            Slides in Marp Markdown
          </label>
          <textarea
            ref={text}
            id="slides-md"
            class="doc-raw"
            spellcheck
            defaultValue={current().content}
            onInput={(e) => change({ content: e.currentTarget.value })}
          />
          {(pane === 'edit' || wide) && !presenting && <WriteHelp target={target} title={current().title} version={version} />}
          <p class="hint slides-help">
            A line with <code>---</code> starts a new slide. <code>&lt;!-- _class: lead --&gt;</code> centers one, and other
            comments become speaker notes.
          </p>
        </div>
        <div class="slides-preview" ref={preview} aria-label="Slides preview" role="region" />
      </div>
      {presenting && marp && (
        <Presenter marp={marp} deck={presenting.deck} start={presenting.start} onClose={() => setPresenting(null)} />
      )}
    </div>
  );
}

/** Full screen, one slide at a time: tap or swipe, arrow keys, Escape to leave. */
function Presenter({ marp, deck, start, onClose }: { marp: Marp; deck: RenderedDeck; start: number; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const slides = useRef<SVGSVGElement[]>([]);
  const [i, setI] = useState(start);
  const [notes, setNotes] = useState(false);
  const total = Math.max(1, deck.notes.length);

  useEffect(() => {
    if (!host.current) return;
    host.current.classList.add('present');
    slides.current = marp.mountDeck(host.current, deck);
    const off = marp.guardLinks(host.current);
    box.current?.focus();
    box.current?.requestFullscreen?.().catch(() => undefined);
    return () => {
      off();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    slides.current.forEach((s, n) => (s.style.display = n === i ? 'block' : 'none'));
  }, [i, deck]);

  const go = (d: number) => setI((n) => Math.min(total - 1, Math.max(0, n + d)));

  // Leaving full screen with the browser's own control also leaves the presentation.
  useEffect(() => {
    const change = () => !document.fullscreenElement && onClose();
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  const startX = useRef<number | null>(null);
  return (
    <div
      class="presenter"
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Slide ${i + 1} of ${total}`}
      onKeyDown={(e) => {
        // Enter and Space on a control press that control.
        if ((e.key === 'Enter' || e.key === ' ') && (e.target as Element).closest('button')) return;
        if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) go(1);
        else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) go(-1);
        else if (e.key === 'Home') setI(0);
        else if (e.key === 'End') setI(total - 1);
        else if (e.key === 'Escape') onClose();
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => (startX.current = e.clientX)}
      onPointerUp={(e) => {
        const from = startX.current;
        startX.current = null;
        if (from === null || (e.target as Element).closest('button')) return;
        const dx = e.clientX - from;
        if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        else go(e.clientX > window.innerWidth / 3 ? 1 : -1);
      }}
    >
      <div class="presenter-slide" ref={host} />
      {notes && deck.notes[i] && <p class="presenter-notes">{deck.notes[i]}</p>}
      <div class="presenter-bar">
        <button type="button" class="btn small" onClick={() => go(-1)} disabled={i === 0} aria-label="Previous slide">
          ‹
        </button>
        <span>
          {i + 1} / {total}
        </span>
        <button type="button" class="btn small" onClick={() => go(1)} disabled={i >= total - 1} aria-label="Next slide">
          ›
        </button>
        <button type="button" class="btn small" aria-pressed={notes} onClick={() => setNotes((v) => !v)}>
          Notes
        </button>
        <button type="button" class="btn small" onClick={onClose}>
          Exit
        </button>
      </div>
    </div>
  );
}
