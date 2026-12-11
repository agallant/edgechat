import { useEffect, useState } from 'preact/hooks';
import { artifacts, artifactsError, createDoc, getArtifact, loadArtifacts } from '../artifacts/artifacts';
import { newSlidesContent, splitFrontMatter, stripComments } from '../artifacts/slides';
import { excerpt, type Artifact, type ArtifactKind } from '../artifacts/store';
import { DocView } from './DocView';
import { DocIcon, PlusIcon, SlidesIcon } from './icons';
import { SlidesView } from './SlidesView';
import { openArtifact, openArtifactId, stillHere } from './nav';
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
  if (id) return <OpenArtifact key={id} id={id} />;
  return <ArtifactList />;
}

/** The editor for an artifact's kind, looked up from the list or, for a link, from storage. */
function OpenArtifact({ id }: { id: string }) {
  const listed = artifacts.value.find((a) => a.id === id)?.kind;
  const [kind, setKind] = useState<ArtifactKind | null | undefined>(listed);
  useEffect(() => {
    if (listed) return;
    let live = true;
    getArtifact(id).then(
      (a) => live && setKind(a?.kind ?? null),
      () => live && setKind(null),
    );
    return () => {
      live = false;
    };
  }, [id]);
  const k = listed ?? kind;
  if (k === undefined) return <div class="page" />;
  // A missing artifact shows the document editor's "not found" page.
  return k === 'slides' ? <SlidesView id={id} /> : <DocView id={id} />;
}

/** A line of the artifact for the list: the first text, without Markdown or Marp directives. */
function preview(a: Artifact): string {
  if (a.kind !== 'slides') return excerpt(a.content);
  return excerpt(stripComments(splitFrontMatter(a.content).body));
}

function ArtifactList() {
  const [error, setError] = useState('');
  useEffect(() => {
    void loadArtifacts();
  }, []);

  const create = async (kind: ArtifactKind) => {
    setError('');
    const here = stillHere();
    try {
      const a = kind === 'slides' ? await createDoc('Untitled slides', newSlidesContent('Title'), 'slides') : await createDoc();
      if (here()) openArtifact(a.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create it.');
    }
  };

  const list = artifacts.value;
  return (
    <Page title="Artifacts">
      <p class="hint">
        Documents and slides you make here are saved on this device as you type, work offline, and export to Markdown,
        HTML or PDF. They’re in the backup file from Settings too.
      </p>
      <div class="row-actions">
        <button type="button" class="btn primary" onClick={() => void create('doc')}>
          <PlusIcon size={18} /> New document
        </button>
        <button type="button" class="btn" onClick={() => void create('slides')}>
          <PlusIcon size={18} /> New slides
        </button>
      </div>
      {(error || artifactsError.value) && (
        <p class="msg-error" role="alert">
          {error || artifactsError.value}
        </p>
      )}
      <section class="panel" aria-labelledby="artifact-list">
        <h2 id="artifact-list">
          Your artifacts <span class="count">{list.length || ''}</span>
        </h2>
        {list.length === 0 ? (
          <p class="hint">Nothing yet. Start a document or slides above.</p>
        ) : (
          <ul class="artifact-list">
            {list.map((a) => (
              <li key={a.id}>
                <button type="button" class="artifact-link" onClick={() => openArtifact(a.id)}>
                  <span class="note-title">
                    {a.kind === 'slides' ? <SlidesIcon size={16} /> : <DocIcon size={16} />}
                    <span class="sr-only">{a.kind === 'slides' ? 'Slides: ' : 'Document: '}</span>
                    {a.title}
                  </span>
                  <span class="note-meta">
                    {when(a.updatedAt)} · {preview(a)}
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
