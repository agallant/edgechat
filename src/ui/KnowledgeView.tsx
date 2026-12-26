import { useEffect, useRef, useState } from 'preact/hooks';
import { formatBytes } from '../llm/cache';
import { settings, updateSettings } from '../settings';
import {
  adding,
  addFromFile,
  buildSearchIndex,
  cancelSearchIndex,
  canStoreCollections,
  cancelAdd,
  collections,
  indexErrors,
  indexes,
  indexing,
  refreshIndexes,
  removeCollection,
  removeSearchIndex,
  type Collection,
} from '../zim/collections';
import { lookupMode, MODE_CHOICES, modePatch } from '../zim/mode';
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
  const count = collections.value.length;
  useEffect(() => {
    void refreshIndexes().catch(() => undefined);
  }, [count]);

  const addFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (fileInput.current) fileInput.current.value = '';
    if (!file) return;
    setMessage('');
    setError('');
    try {
      const c = await addFromFile(file);
      setMessage(
        lookupMode(settings.value, true) === 'wikipedia' || lookupMode(settings.value, true) === 'off'
          ? `Added “${c.title}”. To look things up in it, choose “Offline first” or “Offline collections only” under “Look things up in”.`
          : `Added “${c.title}”. Factual questions are now looked up in it first.`,
      );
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
      </p>

      {collections.value.length > 0 && <LookupChoice />}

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
                  {supported && <SearchIndex c={c} />}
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

/**
 * A collection's word index: lets questions that don't name an article find one. Built on the
 * device when asked, since reading every article takes a while.
 */
function SearchIndex({ c }: { c: Collection }) {
  const meta = indexes.value[c.id];
  const job = indexing.value;
  const mine = job?.id === c.id;
  const error = indexErrors.value[c.id];
  if (mine) {
    const pct = job.total ? Math.floor((job.done / job.total) * 100) : 0;
    return (
      <div class="index-row" role="status">
        <span class="note-meta">
          {job.phase === 'reading' ? `Building the search index… ${pct}%` : `Saving the search index… ${pct}%`}
        </span>
        <progress max={100} value={pct} aria-label={`Search index for ${c.title}`} />
        <button type="button" class="btn small" onClick={cancelSearchIndex}>
          Stop
        </button>
      </div>
    );
  }
  return (
    <div class="index-row">
      <span class="note-meta">
        {meta
          ? `Search index: ${meta.articles.toLocaleString()} articles, ${meta.terms.toLocaleString()} words`
          : 'Finds articles by title. A search index also finds answers in their opening lines, on the device.'}
      </span>
      {error && (
        <span class="msg-error" role="alert">
          {error}
        </span>
      )}
      <div class="index-actions">
        <button type="button" class="btn small" disabled={!!job} onClick={() => buildSearchIndex(c)}>
          {meta ? 'Rebuild index' : 'Build search index'}
        </button>
        {meta && (
          <button type="button" class="btn small" disabled={!!job} onClick={() => void removeSearchIndex(c.id)}>
            Remove index
          </button>
        )}
      </div>
    </div>
  );
}

/** Where factual questions are looked up: offline first, offline only, Wikipedia only, or neither. */
function LookupChoice() {
  const s = settings.value;
  const current = lookupMode(s, true);
  return (
    <section class="panel" aria-labelledby="zim-mode">
      <h2 id="zim-mode">Look things up in</h2>
      <div class="tool-list" role="radiogroup" aria-labelledby="zim-mode">
        {MODE_CHOICES.map((c) => (
          <label class="check" key={c.mode}>
            <input
              type="radio"
              name="lookup-mode"
              value={c.mode}
              checked={current === c.mode}
              onChange={() => updateSettings(modePatch(c.mode, settings.value))}
            />
            <span>
              {c.label}
              <small>{c.hint}</small>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}
