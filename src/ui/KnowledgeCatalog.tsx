import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { formatBytes } from '../llm/cache';
import { CATALOG, entryKey, fetchLiveFile, SUITS_LABEL, type CatalogEntry, type LiveFile } from '../zim/catalog';
import {
  adding,
  canStoreCollections,
  collections,
  discardDownload,
  downloads,
  pauseDownload,
  resumeDownload,
  startDownload,
} from '../zim/collections';
import { DownloadIcon, TrashIcon } from './icons';

/** The latest file of each suggested collection, from Kiwix's catalog, once asked for. */
const live = signal<ReadonlyMap<string, LiveFile | 'error'>>(new Map());
/** Lookups under way, so opening the screen again doesn't ask twice. */
const asking = new Set<string>();

/** Ask Kiwix's catalog for every entry not already known; one that failed is asked again. */
function askCatalog(): void {
  for (const e of CATALOG) {
    const key = entryKey(e);
    const known = live.value.get(key);
    if ((known && known !== 'error') || asking.has(key)) continue;
    asking.add(key);
    fetchLiveFile(e)
      .then(
        (f) => (live.value = new Map(live.value).set(key, f ?? 'error')),
        () => (live.value = new Map(live.value).set(key, 'error')),
      )
      .finally(() => asking.delete(key));
  }
}

/** Ask the catalog on opening the screen, and again when the device comes back online. */
function useCatalog(): void {
  useEffect(() => {
    askCatalog();
    window.addEventListener('online', askCatalog);
    return () => window.removeEventListener('online', askCatalog);
  }, []);
}

/** Free space the browser will give EdgeChat, if it says. */
function useFreeSpace(): number | null {
  const [free, setFree] = useState<number | null>(null);
  useEffect(() => {
    navigator.storage
      ?.estimate?.()
      .then((e) => e.quota !== undefined && setFree(Math.max(0, e.quota - (e.usage ?? 0))))
      .catch(() => undefined);
  }, [downloads.value, collections.value]);
  return free;
}

function Entry({ entry, free, onError }: { entry: CatalogEntry; free: number | null; onError: (m: string) => void }) {
  const key = entryKey(entry);
  const file = live.value.get(key);
  const info = file && file !== 'error' ? file : null;
  const pending = downloads.value.find((d) => d.key === key);
  const active = pending && adding.value?.id === pending.id ? adding.value : null;
  const installed = collections.value.some((c) => (c.name && c.flavour ? `${c.name}_${c.flavour}` : c.name) === key);
  const bytes = info?.bytes ?? entry.approxBytes;
  // For an unfinished download, only what's left has to fit. Resume stays on: it checks again
  // against the file itself, which may hold more than the saved progress says.
  const needed = pending ? pending.size - pending.done : bytes;
  const tooBig = free !== null && !active && needed > free;
  const busy = !!adding.value;

  const run = (action: () => Promise<unknown>) => {
    // A new try clears the last one's failure.
    onError('');
    void action().catch((err: unknown) => onError(`${entry.title}: ${err instanceof Error ? err.message : String(err)}`));
  };

  let action;
  if (installed) action = <span class="badge">On this device</span>;
  else if (active) {
    action = (
      <button type="button" class="btn" onClick={pauseDownload}>
        Pause
      </button>
    );
  } else if (pending) {
    action = (
      <>
        <button type="button" class="btn primary" disabled={busy} onClick={() => run(() => resumeDownload(pending.id))}>
          <DownloadIcon size={18} /> Resume
        </button>
        <button
          type="button"
          class="icon-btn small"
          aria-label={`Delete the unfinished download of ${entry.title}`}
          onClick={() => run(() => discardDownload(pending.id))}
        >
          <TrashIcon size={16} />
        </button>
      </>
    );
  } else {
    action = (
      <button
        type="button"
        class="btn primary"
        disabled={busy || !info || tooBig}
        onClick={() => info && run(() => startDownload(entry, info))}
      >
        <DownloadIcon size={18} /> Download
      </button>
    );
  }

  const done = active?.done ?? pending?.done ?? 0;
  return (
    <li class="catalog-item">
      <div class="collection">
        <span class="note-title">{entry.title}</span>
        <span class="note-meta">
          {[
            `${info ? '' : '≈ '}${formatBytes(bytes)}`,
            info?.date,
            info?.articles ? `${info.articles.toLocaleString()} entries` : undefined,
            SUITS_LABEL[entry.suits],
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span class="note-meta">{entry.about}</span>
        {file === 'error' && <span class="note-meta">Kiwix’s catalog didn’t answer. Try again when you’re online.</span>}
        {tooBig && !installed && (
          <span class="note-meta">
            Not enough space: {pending ? `${formatBytes(needed)} more is needed, and ` : ''}this browser offers EdgeChat{' '}
            {formatBytes(free!)}.
          </span>
        )}
        {pending && (
          <div
            class="progress"
            role="progressbar"
            aria-label={`Downloading ${entry.title}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((done / pending.size) * 100)}
          >
            <div class="bar" style={{ width: `${(done / pending.size) * 100}%` }} />
            <span class="progress-label">
              {active ? 'Downloading' : 'Paused'}: {formatBytes(done)} of {formatBytes(pending.size)}
            </span>
          </div>
        )}
        {pending?.error && !active && <span class="note-meta">{pending.error}</span>}
        {info?.page && (
          <a class="note-meta" href={info.page} target="_blank" rel="noopener noreferrer">
            Browse it on Kiwix
          </a>
        )}
      </div>
      <div class="row-actions">{action}</div>
    </li>
  );
}

/** Suggested collections from Kiwix, downloaded straight into EdgeChat. */
export function KnowledgeCatalog() {
  const free = useFreeSpace();
  const [error, setError] = useState('');
  useCatalog();
  if (!canStoreCollections()) return null;
  return (
    <section class="panel" aria-labelledby="zim-catalog">
      <h2 id="zim-catalog">Download a collection</h2>
      <p class="hint">
        Downloaded from Kiwix’s own server into EdgeChat, where they stay for offline use until you delete them. Big
        downloads can be paused, and carry on where they stopped. Introductions are all the model reads, so they answer
        as well as full articles for a fraction of the size.
      </p>
      {error && (
        <p class="msg-error" role="alert">
          {error}
        </p>
      )}
      <ul class="note-list">
        {CATALOG.map((e) => (
          <Entry key={entryKey(e)} entry={e} free={free} onError={setError} />
        ))}
      </ul>
    </section>
  );
}
