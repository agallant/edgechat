import { useEffect, useRef, useState } from 'preact/hooks';
import { formatBytes } from '../llm/cache';
import {
  addNote,
  indexing,
  loadNotes,
  MAX_NOTE_CHARS,
  notes,
  notesError,
  removeAllNotes,
  removeNote,
  semanticError,
} from '../notes/notes';
import { settings, updateSettings } from '../settings';
import { PlusIcon, TrashIcon, UploadIcon } from './icons';
import { Page } from './Page';

function IndexStatus() {
  const ix = indexing.value;
  if (ix) {
    const dl = ix.download && ix.download.total > 0 ? ix.download : null;
    return (
      <p class="hint" role="status">
        {dl
          ? `Downloading the search model (${formatBytes(dl.loaded)} of ${formatBytes(dl.total)}, once)…`
          : `Indexing your notes… ${ix.done} of ${ix.total}`}
      </p>
    );
  }
  if (semanticError.value && notes.value.length) {
    return (
      <p class="hint" role="status">
        Matching by keywords only for now: the search model couldn't load ({semanticError.value}). It will try again
        next time you add a note or go online.
      </p>
    );
  }
  return null;
}

export function NotesView() {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const enabled = settings.value.tools.notes;

  useEffect(() => {
    // A failed read shows in `notesError`.
    loadNotes().catch(() => undefined);
  }, []);

  const add = () => {
    const note = addNote(title, text);
    if (!note) return;
    setTitle('');
    setText('');
    setMessage(`Added “${note.title}”.`);
  };

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    let added = 0;
    const tooLong: string[] = [];
    const unreadable: string[] = [];
    try {
      for (const f of Array.from(files)) {
        let text: string | null;
        try {
          // Skip reading files that can't fit even at 4 bytes a character; check the rest once decoded.
          text = f.size > MAX_NOTE_CHARS * 4 ? null : await f.text();
        } catch {
          // Moved, deleted or blocked since it was picked: report it and go on with the rest.
          unreadable.push(f.name);
          continue;
        }
        if (text === null || text.trim().length > MAX_NOTE_CHARS) {
          tooLong.push(f.name);
          continue;
        }
        const note = addNote(f.name.replace(/\.(txt|md|markdown)$/i, ''), text);
        if (note) added++;
      }
    } finally {
      const limit = `${MAX_NOTE_CHARS.toLocaleString()} characters`;
      const skipped = tooLong.length ? ` Not added (longer than ${limit}): ${tooLong.join(', ')}. Split them into smaller files.` : '';
      const failed = unreadable.length ? ` Couldn't read: ${unreadable.join(', ')}.` : '';
      setMessage(`${added ? `Added ${added} note${added === 1 ? '' : 's'}.` : 'Nothing added.'}${skipped}${failed}`.trim());
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <Page title="Notes">
      <p class="hint">
        Paste notes, meeting minutes or a document, and ask about them in any chat. They stay on this device, and
        EdgeChat finds the right passages for the model to answer from.
      </p>
      <label class="check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => updateSettings({ tools: { ...settings.value.tools, notes: e.currentTarget.checked } })}
        />
        <span>
          Answer from my notes when a question matches them
          <small>Or ask explicitly: “what do my notes say about…”.</small>
        </span>
      </label>

      <section class="panel" aria-labelledby="add-note">
        <h2 id="add-note">Add a note</h2>
        <label class="field">
          <span>Title (optional)</span>
          <input type="text" value={title} maxLength={120} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <label class="field">
          <span>Text</span>
          <textarea
            rows={8}
            value={text}
            maxLength={MAX_NOTE_CHARS}
            placeholder="Paste or type your note"
            onInput={(e) => setText(e.currentTarget.value)}
          />
        </label>
        <div class="row-actions">
          <button type="button" class="btn primary" disabled={!text.trim()} onClick={add}>
            <PlusIcon size={18} /> Add note
          </button>
          <button type="button" class="btn" onClick={() => fileInput.current?.click()}>
            <UploadIcon size={18} /> Add text files
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            multiple
            hidden
            onChange={(e) => void importFiles(e.currentTarget.files)}
          />
        </div>
        {message && (
          <p class="hint" role="status">
            {message}
          </p>
        )}
        {notesError.value && (
          <p class="msg-error" role="alert">
            {notesError.value}
          </p>
        )}
      </section>

      <section class="panel" aria-labelledby="your-notes">
        <h2 id="your-notes">
          Your notes {notes.value.length > 0 && <span class="count">({notes.value.length})</span>}
        </h2>
        <IndexStatus />
        {notes.value.length === 0 ? (
          <p class="hint">No notes yet.</p>
        ) : (
          <ul class="note-list">
            {notes.value.map((n) => (
              <li key={n.id}>
                <details>
                  <summary>
                    <span class="note-title">{n.title}</span>
                    <span class="note-meta">
                      {new Date(n.updatedAt).toLocaleDateString()} · {n.text.length.toLocaleString()} characters
                    </span>
                  </summary>
                  <p class="note-text">{n.text}</p>
                </details>
                <button
                  type="button"
                  class="icon-btn small"
                  aria-label={`Delete note “${n.title}”`}
                  onClick={() => {
                    if (confirm(`Delete “${n.title}”?`)) void removeNote(n.id);
                  }}
                >
                  <TrashIcon size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {notes.value.length > 1 && (
          <button
            type="button"
            class="btn ghost"
            onClick={() => {
              if (confirm('Delete all notes on this device? This cannot be undone.')) void removeAllNotes();
            }}
          >
            <TrashIcon size={18} /> Delete all notes
          </button>
        )}
      </section>
    </Page>
  );
}
