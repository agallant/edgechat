import { useRef, useState } from 'preact/hooks';
import { formatBytes } from '../llm/cache';
import { settings } from '../settings';
import { adding, addFromFile, canStoreCollections, cancelAdd, collections, removeCollection } from '../zim/collections';
import { TrashIcon, UploadIcon } from './icons';
import { KnowledgeCatalog } from './KnowledgeCatalog';
import { Page } from './Page';

/** Offline knowledge: Kiwix collections kept on this device, which factual questions are answered from first. */
export function KnowledgeView() {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const supported = canStoreCollections();
  const busy = adding.value;

  const addFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (fileInput.current) fileInput.current.value = '';
    if (!file) return;
    setMessage('');
    setError('');
    try {
      const c = await addFromFile(file);
      setMessage(`Added “${c.title}”. Factual questions are now looked up in it first.`);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (text === 'Cancelled.') setMessage('Stopped. Nothing was added.');
      else setError(`Couldn’t add ${file.name}: ${text}`);
    }
  };

  return (
    <Page title="Knowledge">
      <p class="hint">
        Keep encyclopedias and other reference collections on this device, and EdgeChat answers factual questions
        from them first, with no lookup leaving the device. They come from{' '}
        <a href="https://library.kiwix.org" target="_blank" rel="noopener noreferrer">
          Kiwix
        </a>{' '}
        as ZIM files.
        {settings.value.tools.wikipedia
          ? ' When a collection has nothing on a question, live Wikipedia is asked instead (turn that off under Settings → Smart answers).'
          : ' Live Wikipedia is off, so nothing else is asked.'}
      </p>

      <KnowledgeCatalog />

      <section class="panel" aria-labelledby="add-zim">
        <h2 id="add-zim">Add a file from this device</h2>
        {supported ? (
          <>
            <p class="hint">
              Already have a ZIM file, say from the Kiwix app or{' '}
              <a href="https://download.kiwix.org/zim/" target="_blank" rel="noopener noreferrer">
                download.kiwix.org
              </a>
              ? Add it here. It’s copied into EdgeChat, so it stays available offline; you can delete the original
              afterwards.
            </p>
            <div class="row-actions">
              <button type="button" class="btn primary" disabled={!!busy} onClick={() => fileInput.current?.click()}>
                <UploadIcon size={18} /> Add a ZIM file
              </button>
              <input
                ref={fileInput}
                type="file"
                accept=".zim"
                hidden
                onChange={(e) => void addFile(e.currentTarget.files)}
              />
            </div>
            {busy && !busy.download && (
              <>
                <div
                  class="progress"
                  role="progressbar"
                  aria-label={`Copying ${busy.title}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={busy.total ? Math.round((busy.done / busy.total) * 100) : undefined}
                >
                  <div class="bar" style={{ width: `${busy.total ? (busy.done / busy.total) * 100 : 0}%` }} />
                  <span class="progress-label">
                    Copying “{busy.title}”: {formatBytes(busy.done)} of {formatBytes(busy.total)}
                  </span>
                </div>
                <button type="button" class="btn" onClick={cancelAdd}>
                  Stop
                </button>
              </>
            )}
          </>
        ) : (
          <p class="hint">This browser can’t keep large files for EdgeChat. Try a current version of Safari, Chrome, Edge or Firefox.</p>
        )}
        {message && (
          <p class="hint" role="status">
            {message}
          </p>
        )}
        {error && (
          <p class="msg-error" role="alert">
            {error}
          </p>
        )}
      </section>

      <section class="panel" aria-labelledby="your-zims">
        <h2 id="your-zims">On this device</h2>
        {collections.value.length === 0 ? (
          <p class="hint">No collections yet.</p>
        ) : (
          <ul class="note-list">
            {collections.value.map((c) => (
              <li key={c.id}>
                <div class="collection">
                  <span class="note-title">{c.title}</span>
                  <span class="note-meta">{[formatBytes(c.size), c.date, c.language].filter(Boolean).join(' · ')}</span>
                  {c.description && <span class="note-meta">{c.description}</span>}
                </div>
                <button
                  type="button"
                  class="icon-btn small"
                  aria-label={`Delete “${c.title}”`}
                  onClick={() => {
                    if (confirm(`Delete “${c.title}” from this device?`)) void removeCollection(c.id);
                  }}
                >
                  <TrashIcon size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}
