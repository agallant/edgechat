import { useEffect, useState } from 'preact/hooks';
import { artifacts, artifactsError, createDoc, loadArtifacts } from '../artifacts/artifacts';
import { excerpt } from '../artifacts/store';
import { DocView } from './DocView';
import { PlusIcon } from './icons';
import { openArtifact, openArtifactId } from './nav';
import { Page } from './Page';

function when(t: number): string {
  const d = new Date(t);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function ArtifactsView() {
  const id = openArtifactId.value;
  if (id) return <DocView key={id} id={id} />;
  return <ArtifactList />;
}

function ArtifactList() {
  const [error, setError] = useState('');
  useEffect(() => {
    void loadArtifacts();
  }, []);

  const create = async () => {
    setError('');
    try {
      openArtifact((await createDoc()).id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the document.');
    }
  };

  const list = artifacts.value;
  return (
    <Page title="Artifacts">
      <p class="hint">
        Documents you write here are saved on this device as you type, work offline, and export to Markdown, HTML or
        PDF. They’re in the backup file from Settings too.
      </p>
      <div class="row-actions">
        <button type="button" class="btn primary" onClick={() => void create()}>
          <PlusIcon size={18} /> New document
        </button>
      </div>
      {(error || artifactsError.value) && (
        <p class="msg-error" role="alert">
          {error || artifactsError.value}
        </p>
      )}
      <section class="panel" aria-labelledby="artifact-list">
        <h2 id="artifact-list">
          Your documents <span class="count">{list.length || ''}</span>
        </h2>
        {list.length === 0 ? (
          <p class="hint">Nothing yet. Start a new document above.</p>
        ) : (
          <ul class="artifact-list">
            {list.map((a) => (
              <li key={a.id}>
                <button type="button" class="artifact-link" onClick={() => openArtifact(a.id)}>
                  <span class="note-title">{a.title}</span>
                  <span class="note-meta">
                    {when(a.updatedAt)} · {excerpt(a.content)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}
