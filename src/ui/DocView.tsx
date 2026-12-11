import { useEffect, useRef, useState } from 'preact/hooks';
import { createDoc } from '../artifacts/artifacts';
import { downloadText, fileName, htmlPage, safeHref } from '../artifacts/export';
import { ArtifactBar } from './artifacts/ArtifactBar';
import { useArtifact } from './artifacts/useArtifact';
import { BackIcon } from './icons';
import { closeArtifact, openArtifact, stillHere } from './nav';
import type { Anchor, DocEditor, Format } from './artifacts/milkdown';
import { WriteHelp, type WriteTarget } from './WriteHelp';

const TOOLS: { f: Format; label: string; text: string }[] = [
  { f: 'bold', label: 'Bold', text: 'B' },
  { f: 'italic', label: 'Italic', text: 'I' },
  { f: 'strike', label: 'Strikethrough', text: 'S' },
  { f: 'code', label: 'Inline code', text: '</>' },
  { f: 'h1', label: 'Heading 1', text: 'H1' },
  { f: 'h2', label: 'Heading 2', text: 'H2' },
  { f: 'h3', label: 'Heading 3', text: 'H3' },
  { f: 'text', label: 'Plain paragraph', text: '¶' },
  { f: 'bullets', label: 'Bulleted list', text: '•' },
  { f: 'numbers', label: 'Numbered list', text: '1.' },
  { f: 'quote', label: 'Quote', text: '❝' },
  { f: 'codeblock', label: 'Code block', text: '{ }' },
  { f: 'rule', label: 'Divider', text: '—' },
  { f: 'undo', label: 'Undo', text: '↶' },
  { f: 'redo', label: 'Redo', text: '↷' },
];

/**
 * A writing-help target that also counts the title: an outline is written for a title, so a new
 * title makes it stale like any change to the text.
 */
function titled<A>(target: WriteTarget<A>, title: () => string): WriteTarget<{ inner: A; title: string }> {
  return {
    context: () => {
      const got = target.context();
      return got && { ctx: got.ctx, anchor: { inner: got.anchor, title: title() } };
    },
    apply: (anchor, text, inline) => title() === anchor.title && target.apply(anchor.inner, text, inline),
    changed: (anchor) => title() !== anchor.title || target.changed(anchor.inner),
  };
}

/** One document: formatted or raw Markdown editing, saved as you type, with exports. */
export function DocView({ id }: { id: string }) {
  const { doc, status, message, setMessage, version, latest, change, flush, deleteIt, beforeFlush } = useArtifact(id);
  const [mode, setMode] = useState<'rich' | 'raw'>('rich');
  const [editorReady, setEditorReady] = useState(false);
  const raw = useRef<HTMLTextAreaElement>(null);
  const editorRoot = useRef<HTMLDivElement>(null);
  const editor = useRef<DocEditor | null>(null);
  // The formatted editor reports its last edits after a short pause; a save takes them first.
  beforeFlush.current = () => editor.current?.flush();
  // The formatted editor, loaded on first use.
  useEffect(() => {
    if (mode !== 'rich' || !doc || !editorRoot.current) return;
    let cancelled = false;
    const root = editorRoot.current;
    setEditorReady(false);
    import('./artifacts/milkdown')
      .then((m) => m.createEditor(root, latest.current?.content ?? '', (content) => change({ content })))
      .then(
        (e) => {
          if (cancelled) return void e.destroy();
          editor.current = e;
          setEditorReady(true);
        },
        () => {
          if (cancelled) return;
          setMessage("The formatted editor couldn't load, so this shows the Markdown instead.");
          setMode('raw');
        },
      );
    return () => {
      cancelled = true;
      const e = editor.current;
      editor.current = null;
      root.replaceChildren();
      void e?.destroy();
    };
  }, [mode, doc?.id]);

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
          <p class="hint">This document isn’t on this device. It may have been deleted, or made on another device.</p>
        </div>
      </div>
    );
  }

  const current = () => latest.current ?? doc;
  const exportAs = async (kind: 'md' | 'html' | 'pdf') => {
    try {
      editor.current?.flush();
    } catch {
      // Export what has arrived so far.
    }
    const a = current();
    if (kind === 'md') return downloadText(fileName(a.title, 'md'), a.content, 'text/markdown;charset=utf-8');
    try {
      const { markdownToHtml } = await import('./artifacts/milkdown');
      const body = await markdownToHtml(a.content);
      if (kind === 'html') return downloadText(fileName(a.title, 'html'), htmlPage(a.title, body), 'text/html;charset=utf-8');
      printHtml(a.title, body);
    } catch {
      setMessage("Couldn't prepare the export. Try Markdown, which always works.");
    }
  };

  const richTarget: WriteTarget<Anchor> = {
    context: () => editor.current?.context() ?? null,
    apply: (anchor, text, inline) => editor.current?.apply(anchor, text, inline) ?? false,
    changed: (anchor) => editor.current?.changed(anchor) ?? true,
  };
  const rawTarget: WriteTarget<RawAnchor> = {
    context: () => {
      const t = raw.current;
      if (!t) return null;
      const { value } = t;
      let { selectionStart: s, selectionEnd: e } = t;
      // Spaces and line breaks at the edges of a selection stay where they are, so a rewrite
      // can't join two sentences or paragraphs.
      while (s < e && /\s/.test(value[s] ?? '')) s++;
      while (e > s && /\s/.test(value[e - 1] ?? '')) e--;
      const selected = value.slice(s, e);
      // A selection that starts a heading line is a block: the heading has to stay one.
      const heading = (s === 0 || value[s - 1] === '\n') && /^#{1,6}\s/.test(selected);
      return {
        ctx: { before: value.slice(0, s), selected, after: value.slice(e), inline: !selected.includes('\n') && !heading },
        anchor: { value, from: s, to: e },
      };
    },
    apply: (anchor, text, inline) => {
      const t = raw.current;
      if (!t || t.value !== anchor.value) return false;
      let { from, to } = anchor;
      let insert = text;
      if (!anchor.value.trim()) {
        from = 0;
        to = anchor.value.length;
      } else if (from === to && !inline) {
        // A new paragraph after the one the cursor is in.
        const end = anchor.value.indexOf('\n\n', from);
        from = to = end < 0 ? anchor.value.length : end;
        insert = `${anchor.value.slice(0, from).trimEnd() ? '\n\n' : ''}${text}`;
      }
      t.focus();
      t.setSelectionRange(from, to);
      // execCommand keeps the browser's own undo working; setRangeText is the fallback.
      if (!document.execCommand('insertText', false, insert)) {
        t.setRangeText(insert, from, to, 'end');
        change({ content: t.value });
      }
      return true;
    },
    changed: (anchor) => raw.current?.value !== anchor.value,
  };

  /** A new deck from this document's headings, built by code; the document stays as it is. */
  const makeSlides = async () => {
    // Only from a saved document: a failed save keeps it open with its draft.
    const here = stillHere();
    if (!(await flush())) return;
    const a = current();
    try {
      const { docToSlides } = await import('../artifacts/slides-from-doc');
      const deck = await createDoc(a.title, docToSlides(a.title, a.content), 'slides');
      // Left for somewhere else meanwhile: the deck is in the list, and that move stands.
      if (here()) openArtifact(deck.id);
    } catch {
      setMessage("Couldn't make slides on this device.");
    }
  };

  const link = () => {
    const href = window.prompt('Link address (leave empty to remove the link)', 'https://');
    if (href === null) return;
    const h = href.trim();
    if (h && !safeHref(h)) return setMessage('Links must start with https://, http://, mailto: or #.');
    editor.current?.link(h === 'https://' ? '' : h);
  };

  return (
    <div class="page doc-page">
      <ArtifactBar
        doc={doc}
        status={status}
        flush={flush}
        onDelete={() => void deleteIt(current().title)}
        onError={setMessage}
        onTitle={(title) => change({ title })}
      >
        <button type="button" onClick={() => void exportAs('md')}>
          Markdown (.md)
        </button>
        <button type="button" onClick={() => void exportAs('html')}>
          Web page (.html)
        </button>
        <button type="button" onClick={() => void exportAs('pdf')}>
          PDF (print)…
        </button>
        <button type="button" onClick={() => void makeSlides()}>
          Make slides…
        </button>
      </ArtifactBar>
      <div class="doc-modes" role="group" aria-label="View">
        <button type="button" aria-pressed={mode === 'rich'} onClick={() => setMode('rich')}>
          Formatted
        </button>
        <button type="button" aria-pressed={mode === 'raw'} onClick={() => void flush().then((ok) => ok && setMode('raw'))}>
          Markdown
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
      {mode === 'rich' && (
        <div class="doc-toolbar" role="toolbar" aria-label="Formatting">
          {TOOLS.map((t) => (
            <button
              key={t.f}
              type="button"
              aria-label={t.label}
              title={t.label}
              disabled={!editorReady}
              // Keep the selection in the document.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => editor.current?.format(t.f)}
            >
              {t.text}
            </button>
          ))}
          <button type="button" aria-label="Link" title="Link" disabled={!editorReady} onPointerDown={(e) => e.preventDefault()} onClick={link}>
            🔗
          </button>
        </div>
      )}
      {mode === 'rich' ? (
        editorReady && <WriteHelp key="rich" target={titled(richTarget, () => current().title)} title={current().title} version={version} />
      ) : (
        <WriteHelp key="raw" target={titled(rawTarget, () => current().title)} title={current().title} version={version} />
      )}
      <div class="page-body doc-body">
        {mode === 'rich' ? (
          <>
            {!editorReady && <p class="hint">Loading the editor…</p>}
            <div class="doc-editor md" ref={editorRoot} />
          </>
        ) : (
          <>
            <label class="sr-only" for="doc-raw">
              Markdown
            </label>
            <textarea
              ref={raw}
              id="doc-raw"
              class="doc-raw"
              spellcheck
              defaultValue={current().content}
              onInput={(e) => change({ content: e.currentTarget.value })}
            />
          </>
        )}
      </div>
    </div>
  );
}

interface RawAnchor {
  value: string;
  from: number;
  to: number;
}

/** Print the document on its own; "Save as PDF" in the print dialog makes the PDF. */
function printHtml(title: string, bodyHtml: string): void {
  document.querySelector('.print-doc')?.remove();
  const div = document.createElement('div');
  div.className = 'print-doc md';
  div.innerHTML = bodyHtml;
  document.body.append(div);
  document.body.classList.add('printing');
  const before = document.title;
  document.title = title;
  const done = () => {
    window.removeEventListener('afterprint', done);
    document.body.classList.remove('printing');
    document.title = before;
    div.remove();
  };
  window.addEventListener('afterprint', done);
  window.print();
}
