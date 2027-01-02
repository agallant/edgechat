import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { artifacts, artifactsError, createDoc, getArtifact, loadArtifacts } from '../artifacts/artifacts';
import { isMarkdownFile, markdownImport } from '../artifacts/import-md';
import { newSlidesContent, splitFrontMatter, stripComments } from '../artifacts/slides';
import { excerpt, MAX_CONTENT, type Artifact, type ArtifactKind } from '../artifacts/store';
import { parseNotebook } from '../notebook/format';
import { DocView } from './DocView';
import { DocIcon, NotebookIcon, PlusIcon, SheetIcon, SlidesIcon, UploadIcon } from './icons';
import { notebookFromFile, NotebookView } from './NotebookView';
import { importNotice } from '../sheets/book';
import { SheetView, sheetFromFile } from './SheetView';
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

/**
 * A note about the last import, kept outside the list so one that finishes after the list was left
 * (say, a large file still being read) is there on coming back.
 */
const importNote = signal('');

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
  if (k === 'slides') return <SlidesView id={id} />;
  if (k === 'sheet') return <SheetView id={id} />;
  if (k === 'notebook') return <NotebookView id={id} />;
  return <DocView id={id} />;
}

/** A line of the artifact for the list: the first text, without Markdown or Marp directives. */
function preview(a: Artifact): string {
  if (a.kind === 'sheet') return excerpt(a.content.split('\n', 3).join(' · ').replace(/,+/g, ', '));
  if (a.kind === 'notebook') return excerpt(parseNotebook(a.content).cells.map((c) => c.code.trim()).filter(Boolean).join(' · '));
  if (a.kind !== 'slides') return excerpt(a.content);
  return excerpt(stripComments(splitFrontMatter(a.content).body));
}

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function ArtifactList() {
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void loadArtifacts();
  }, []);

  const importFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (picker.current) picker.current.value = '';
    if (!file) return;
    setError('');
    importNote.value = '';
    const here = stillHere();
    try {
      if (isMarkdownFile(file.name, file.type)) {
        if (file.size > MAX_CONTENT * 4) throw new Error('That file is too large to open as a document here.');
        const { kind, title, content } = markdownImport(file.name, await file.text());
        const a = await createDoc(title, content, kind);
        if (here()) openArtifact(a.id);
        return;
      }
      if (/\.docx$/i.test(file.name) || file.type === DOCX_TYPE) {
        if (file.size > MAX_CONTENT * 4) throw new Error('That file is too large to open as a document here.');
        const { docxImport } = await import('../artifacts/docx-import');
        const { title, content, droppedImages, droppedEquations, droppedSymbols, droppedNotes } = await docxImport(file.name, await file.arrayBuffer());
        const a = await createDoc(title, content, 'doc');
        const notes: string[] = [];
        if (droppedImages) {
          const one = droppedImages === 1;
          notes.push(`${one ? 'one picture' : `${droppedImages} pictures`} couldn’t come along (only PNG, JPEG and GIF pictures, up to 3 MB in all), so ${one ? 'it shows as its' : 'they show as their'} description`);
        }
        if (droppedEquations) {
          const one = droppedEquations === 1;
          notes.push(`${one ? 'one equation' : `${droppedEquations} equations`} with fractions, scripts or other layout ${one ? 'shows' : 'show'} as [equation]`);
        }
        if (droppedSymbols) {
          const one = droppedSymbols === 1;
          notes.push(`${one ? 'one symbol' : `${droppedSymbols} symbols`} from a symbol font ${one ? 'shows' : 'show'} as [symbol]`);
        }
        if (droppedNotes) {
          const one = droppedNotes === 1;
          notes.push(`${one ? 'one footnote or endnote was' : `${droppedNotes} footnotes and endnotes were`} left out`);
        }
        if (notes.length) importNote.value = `In “${a.title}”, ${notes.join('; and ')}.`;
        else if (here()) openArtifact(a.id);
        return;
      }
      if (/\.(?:py|ipynb)$/i.test(file.name)) {
        const a = await createDoc(file.name.replace(/\.[^.]+$/, '') || 'Imported notebook', await notebookFromFile(file), 'notebook');
        if (here()) openArtifact(a.id);
        return;
      }
      const { title, content, cut, left, ...sheets } = await sheetFromFile(file);
      const a = await createDoc(title, content, 'sheet', sheets);
      const note = importNotice(a.title, cut, left);
      if (note) importNote.value = note;
      if (here() && !note) openArtifact(a.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That file couldn’t be read.');
    }
  };

  const create = async (kind: ArtifactKind) => {
    setError('');
    const here = stillHere();
    try {
      const a =
        kind === 'slides'
          ? await createDoc('Untitled slides', newSlidesContent('Title'), 'slides')
          : kind === 'sheet'
            ? await createDoc('Untitled sheet', '', 'sheet')
            : kind === 'notebook'
              ? await createDoc('Untitled notebook', '', 'notebook')
              : await createDoc();
      if (here()) openArtifact(a.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create it.');
    }
  };

  const list = artifacts.value;
  return (
    <Page title="Artifacts">
      <p class="hint">
        Documents, slides, sheets and notebooks you make here are saved on this device as you type, work offline, and export
        (Markdown, Word, Excel, CSV, marimo, Jupyter, HTML or PDF). They’re in the backup file from Settings too.
      </p>
      <div class="row-actions">
        <button type="button" class="btn primary" onClick={() => void create('doc')}>
          <PlusIcon size={18} /> New document
        </button>
        <button type="button" class="btn" onClick={() => void create('slides')}>
          <PlusIcon size={18} /> New slides
        </button>
        <button type="button" class="btn" onClick={() => void create('sheet')}>
          <PlusIcon size={18} /> New sheet
        </button>
        <button type="button" class="btn" onClick={() => void create('notebook')}>
          <PlusIcon size={18} /> New notebook
        </button>
        <button type="button" class="btn" onClick={() => picker.current?.click()}>
          <UploadIcon size={18} /> Open a file
        </button>
        <input
          ref={picker}
          type="file"
          accept={`.csv,.tsv,.txt,.xlsx,.docx,.py,.ipynb,.md,.markdown,text/markdown,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,${DOCX_TYPE}`}
          hidden
          aria-label="Open a CSV, Excel, marimo, Jupyter or Markdown file"
          onChange={(e) => void importFile(e.currentTarget.files)}
        />
      </div>
      {importNote.value && (
        <p class="hint" role="status">
          {importNote.value}{' '}
          <button type="button" class="link-btn inline" onClick={() => (importNote.value = '')}>
            Dismiss
          </button>
        </p>
      )}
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
          <p class="hint">Nothing yet. Start a document, slides, a sheet or a notebook above.</p>
        ) : (
          <ul class="artifact-list">
            {list.map((a) => (
              <li key={a.id}>
                <button type="button" class="artifact-link" onClick={() => openArtifact(a.id)}>
                  <span class="note-title">
                    {a.kind === 'slides' ? (
                      <SlidesIcon size={16} />
                    ) : a.kind === 'sheet' ? (
                      <SheetIcon size={16} />
                    ) : a.kind === 'notebook' ? (
                      <NotebookIcon size={16} />
                    ) : (
                      <DocIcon size={16} />
                    )}
                    <span class="sr-only">{{ slides: 'Slides: ', sheet: 'Sheet: ', notebook: 'Notebook: ', doc: 'Document: ' }[a.kind]}</span>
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
