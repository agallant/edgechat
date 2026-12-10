import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { duplicate, getArtifact, remove, save } from '../artifacts/artifacts';
import { downloadText, fileName, htmlPage, safeHref } from '../artifacts/export';
import { cleanTitle, type Artifact } from '../artifacts/store';
import { BackIcon } from './icons';
import { closeArtifact, openArtifact, setLeaveGuard } from './nav';
import type { Anchor, DocEditor, Format } from './artifacts/milkdown';
import { WriteHelp, type WriteTarget } from './WriteHelp';

/** Shown on the next document opened, e.g. after a conflict copy was made. */
const notice = signal<string | null>(null);

/**
 * Edits made while a save turned into a conflict copy: the copy's editor picks them up, so
 * nothing typed in the meantime is lost.
 */
let carried: { id: string; patch: Partial<Pick<Artifact, 'title' | 'content'>> } | null = null;

const SAVE_DELAY = 600;

type Status = 'saved' | 'unsaved' | 'saving' | 'error';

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

/** One document: formatted or raw Markdown editing, saved as you type, with exports. */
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

export function DocView({ id }: { id: string }) {
  const [doc, setDoc] = useState<Artifact | null | undefined>(undefined);
  const [mode, setMode] = useState<'rich' | 'raw'>('rich');
  const [status, setStatus] = useState<Status>('saved');
  const [message, setMessage] = useState<string | null>(notice.value);
  const [editorReady, setEditorReady] = useState(false);
  /** Counts changes to the text, so a pending suggestion is dropped when the person types on. */
  const [version, setVersion] = useState(0);
  const raw = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<Artifact | null>(null);
  /** Changed since the last save started. A ref, so a delayed save never reads a stale status. */
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  /** Set while a delete is in progress, so no save brings the document back. */
  const deleting = useRef(false);
  const editorRoot = useRef<HTMLDivElement>(null);
  const editor = useRef<DocEditor | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const closeMenu = () => menu.current?.removeAttribute('open');

  // Close the export menu on a tap anywhere outside it.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) closeMenu();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);

  useEffect(() => {
    notice.value = null;
    let live = true;
    getArtifact(id).then(
      (a) => {
        if (!live) return;
        const draft = carried?.id === id ? carried.patch : null;
        carried = null;
        const shown = a && draft ? { ...a, ...draft } : a;
        latest.current = shown ?? null;
        setDoc(shown ?? null);
        if (shown && draft) {
          dirty.current = true;
          setStatus('unsaved');
          timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
        }
      },
      () => live && setDoc(null),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const flushRef = useRef<() => Promise<boolean>>(() => Promise.resolve(true));
  /** Flushes run one after another, so each one's answer covers every save before it. */
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  /**
   * Save now if anything changed. True when everything is saved and this document is still the
   * one open; false after a failed save (the draft is kept), a conflict copy or a delete.
   */
  const flush = (): Promise<boolean> => {
    const next = queue.current.then(flushNow, flushNow);
    queue.current = next;
    return next;
  };
  const flushNow = async (): Promise<boolean> => {
    try {
      editor.current?.flush();
    } catch {
      // The editor's last edits then arrive with its next change.
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await saving.current;
    // Edits typed while a save runs are saved too before this answers.
    for (;;) {
      const a = latest.current;
      if (!a || deleting.current) return false;
      if (!dirty.current) return true;
      if (!(await saveOnce(a))) return false;
    }
  };
  /** One save of `a`; true when it was saved here (not a conflict copy or a failure). */
  const saveOnce = (a: Artifact): Promise<boolean> => {
    dirty.current = false;
    setStatus('saving');
    const run = save(a).then(
      (r) => {
        if (r.kind === 'conflict') {
          const what = r.deleted ? 'deleted' : 'changed';
          // Edits made while this save ran go to the copy too.
          const now = latest.current;
          if (dirty.current && now) {
            const patch: Partial<Pick<Artifact, 'title' | 'content'>> = { content: now.content };
            if (now.title !== a.title) patch.title = now.title;
            carried = { id: r.copy.id, patch };
          }
          dirty.current = false;
          notice.value = `Another tab ${what} “${a.title}” while you were editing. Your version was saved as “${r.copy.title}”, open here.`;
          latest.current = null;
          openArtifact(r.copy.id);
          return false;
        }
        // Edits made while saving stay unsaved, on top of the new revision, for the next round.
        const now = latest.current;
        latest.current = now ? { ...now, rev: r.artifact.rev } : r.artifact;
        setStatus(dirty.current ? 'unsaved' : 'saved');
        return true;
      },
      (err: unknown) => {
        dirty.current = true;
        setStatus('error');
        setMessage(err instanceof Error ? err.message : "Couldn't save on this device. Export the document to keep it.");
        return false;
      },
    );
    saving.current = run;
    return run;
  };
  flushRef.current = flush;

  // Save soon after each change, and at once when the page is hidden or closed.
  const change = (patch: Partial<Pick<Artifact, 'title' | 'content'>>) => {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...patch };
    // A new title changes what an outline was written for, so it counts too.
    if (patch.content !== undefined || patch.title !== undefined) setVersion((v) => v + 1);
    dirty.current = true;
    setStatus('unsaved');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
  };
  // Leaving by the sidebar or the browser's back button saves first, like the Back button. A
  // document deleted or replaced by its conflict copy has nothing left to save here.
  useEffect(() => setLeaveGuard(() => (latest.current ? flushRef.current() : Promise.resolve(true))), []);
  useEffect(() => {
    const now = () => void flushRef.current();
    const hidden = () => document.visibilityState === 'hidden' && now();
    window.addEventListener('pagehide', now);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', now);
      document.removeEventListener('visibilitychange', hidden);
      now();
    };
  }, []);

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

  // The draft stays until the delete has worked, so a failed delete loses nothing.
  const deleteDoc = async () => {
    if (!confirm(`Delete “${current().title}” from this device?`)) return;
    deleting.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await saving.current;
    try {
      await remove(doc.id);
    } catch {
      deleting.current = false;
      setMessage("Couldn't delete the document on this device.");
      if (dirty.current) timer.current = setTimeout(() => void flushRef.current(), SAVE_DELAY);
      return;
    }
    latest.current = null;
    dirty.current = false;
    closeArtifact();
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

  const link = () => {
    const href = window.prompt('Link address (leave empty to remove the link)', 'https://');
    if (href === null) return;
    const h = href.trim();
    if (h && !safeHref(h)) return setMessage('Links must start with https://, http://, mailto: or #.');
    editor.current?.link(h === 'https://' ? '' : h);
  };

  return (
    <div class="page doc-page">
      <header class="topbar doc-bar">
        <button type="button" class="icon-btn" onClick={() => void flush().then((ok) => ok && closeArtifact())} aria-label="Back to artifacts">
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
          onInput={(e) => change({ title: e.currentTarget.value })}
          onBlur={(e) => (e.currentTarget.value = cleanTitle(e.currentTarget.value))}
        />
        <span class={`doc-status ${status}`} role="status">
          {status === 'saved' ? 'Saved' : status === 'error' ? 'Not saved' : 'Saving…'}
        </span>
        <details class="doc-menu" ref={menu}>
          <summary class="btn small">Export</summary>
          <div class="doc-menu-items" onClick={closeMenu}>
            <button type="button" onClick={() => void exportAs('md')}>
              Markdown (.md)
            </button>
            <button type="button" onClick={() => void exportAs('html')}>
              Web page (.html)
            </button>
            <button type="button" onClick={() => void exportAs('pdf')}>
              PDF (print)…
            </button>
            <hr />
            <button
              type="button"
              onClick={() =>
                void flush()
                  .then((ok) => (ok ? duplicate(doc.id) : null))
                  .then(
                    (c) => c && openArtifact(c.id),
                    () => setMessage("Couldn't duplicate the document on this device."),
                  )
              }
            >
              Duplicate
            </button>
            <button
              type="button"
              class="danger"
              onClick={() => void deleteDoc()}
            >
              Delete
            </button>
          </div>
        </details>
      </header>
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
