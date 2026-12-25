import { useEffect, useRef, useState } from 'preact/hooks';
import { downloadText, escapeHtml, fileName, htmlPage, printHtml } from '../artifacts/export';
import { emptyNotebook, fromIpynb, newCellId, parseNotebook, serializeNotebook, toIpynb, toMarimo, type Notebook, type NotebookCell } from '../notebook/format';
import { affected, buildGraph } from '../notebook/graph';
import type { CellResult } from '../notebook/protocol';
import {
  analyzeCells,
  forgetNames,
  parseMarimo,
  python,
  pythonPackages,
  PYTHON_MB,
  PythonStopped,
  runCell,
  startPython,
  stopPython,
  type Analysis,
} from '../notebook/python';
import { packagesStatus } from '../notebook/packages';
import { canSuggest, roughDefs } from '../notebook/assist';
import { cancelCodeSuggestion, suggestCode } from '../notebook/code-help';
import { paramsB } from '../llm/catalog';
import { engine, generating, loadedModel } from '../llm/engine';
import { ArtifactBar } from './artifacts/ArtifactBar';
import { useArtifact } from './artifacts/useArtifact';
import { BackIcon, PlusIcon, SparkIcon, TrashIcon } from './icons';
import { Markdown } from './Markdown';
import { closeArtifact } from './nav';

/** Code from the model needs a model that can write it: about a billion parameters. */
const CODE_MIN_PARAMS = 1;

type CodeHelp =
  | { id: string; kind: 'working' }
  | { id: string; kind: 'preview'; code: string; from: string }
  | { id: string; kind: 'note'; text: string };

const OK_KEY = 'edgechat:python-ok';

/** Why a cell didn't run this time, shown in place of its output. */
type Blocked = Record<string, string>;

/**
 * A Python notebook that follows marimo's rules: each name is defined in one cell, and running a
 * cell runs the cells that read its names after it. Python (Pyodide) runs in a worker; Stop ends
 * it, and Run all builds everything again.
 */
export function NotebookView({ id }: { id: string }) {
  const { doc, status, message, setMessage, latest, change, flush, deleteIt } = useArtifact(id);
  const [nb, setNb] = useState<Notebook | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Blocked>({});
  /** Names from the last analysis, for exports and for forgetting a deleted cell's names. */
  const names = useRef(new Map<string, Analysis>());
  const busy = useRef(false);
  /** The latest notebook, so results arriving one by one don't overwrite each other. */
  const current = useRef<Notebook>({ cells: [] });
  const [help, setHelp] = useState<CodeHelp | null>(null);
  const params = paramsB(loadedModel.value?.params);
  const canHelp = engine.value.kind === 'ready' && params >= CODE_MIN_PARAMS;
  // Leaving the notebook stops code being written for it.
  useEffect(() => () => cancelCodeSuggestion(), []);
  if (nb) current.current = nb;

  useEffect(() => {
    if (doc && !nb) setNb(doc.content ? parseNotebook(doc.content) : emptyNotebook());
  }, [doc?.id]);
  // Python stays up while a notebook is open, and goes when the last one closes.
  useEffect(() => () => stopPython(), []);

  if (doc === undefined || (doc && !nb)) return <div class="page" />;
  if (doc === null || !nb) {
    return (
      <div class="page">
        <header class="topbar">
          <button type="button" class="icon-btn" onClick={closeArtifact} aria-label="Back to artifacts">
            <BackIcon />
          </button>
          <h1>Not found</h1>
        </header>
        <div class="page-body">
          <p class="hint">This notebook isn’t on this device. It may have been deleted, or made on another device.</p>
        </div>
      </div>
    );
  }

  const commit = (next: Notebook) => {
    setNb(next);
    change({ content: serializeNotebook(next) });
  };
  const patchCell = (cellId: string, patch: Partial<NotebookCell>) => {
    const next = { cells: current.current.cells.map((c) => (c.id === cellId ? { ...c, ...patch } : c)) };
    current.current = next;
    commit(next);
  };

  const ensurePython = async (): Promise<boolean> => {
    if (python.value.kind === 'ready') return true;
    if (!confirmPython()) return false;
    try {
      await startPython();
      return true;
    } catch (err) {
      setMessage(`Python couldn’t start: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  /** Run `ids` (or every cell), then every cell downstream of them, in dependency order. */
  const run = async (ids: string[] | 'all') => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (!(await ensurePython())) return;
      const cells = current.current.cells;
      const analysis = await analyzeCells(cells.map((c) => ({ id: c.id, code: c.code })));
      names.current = new Map(analysis.map((a) => [a.id, a]));
      const graph = buildGraph(analysis.filter((a) => !a.error));
      const why: Blocked = {};
      for (const a of analysis) if (a.error) why[a.id] = a.error;
      for (const [cid, e] of graph.errors) why[cid] = e;
      // Cells downstream of an error don't run, and say so rather than keep an old output.
      for (const c of cells) if (!why[c.id] && !graph.order.includes(c.id)) why[c.id] = 'Didn’t run: a cell it reads from has an error.';
      const order = ids === 'all' ? graph.order : affected(graph, ids.filter((x) => !why[x]));
      // A requested cell that can't run shows why; so do the cells downstream of it.
      for (const cid of ids === 'all' ? cells.map((c) => c.id) : ids) if (why[cid]) patchCell(cid, { result: undefined });
      const failed = new Set<string>();
      for (const cid of order) {
        const a = names.current.get(cid)!;
        const cell = current.current.cells.find((c) => c.id === cid);
        if (!cell) continue;
        if ([...graph.parents.get(cid)!].some((p) => failed.has(p) || why[p])) {
          failed.add(cid);
          why[cid] = 'Didn’t run: a cell it reads from has an error.';
          patchCell(cid, { result: undefined });
          continue;
        }
        setRunning(cid);
        let result: CellResult;
        try {
          result = await runCell(cell.code, a.refs, a.defs);
        } catch (err) {
          if (err instanceof PythonStopped) {
            setMessage('Stopped. Python restarted, so the names cells defined are gone: Run all builds them again.');
            return;
          }
          result = { stdout: '', output: null, error: err instanceof Error ? err.message : String(err) };
        }
        if (result.error) failed.add(cid);
        delete why[cid];
        patchCell(cid, { result });
      }
      setBlocked(why);
    } catch (err) {
      if (!(err instanceof PythonStopped)) setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      busy.current = false;
      setRunning(null);
    }
  };

  /** Notebook help for one cell: the model writes its code, shown as a preview to accept. */
  const askCode = async (id: string) => {
    const cells = current.current?.cells ?? [];
    const cell = cells.find((c) => c.id === id);
    if (!cell) return;
    const others = cells.filter((c) => c.id !== id);
    setHelp({ id, kind: 'working' });
    try {
      const r = await suggestCode({ cell: cell.code, defined: others.flatMap((c) => roughDefs(c.code)), others: others.map((c) => c.code) });
      setHelp((h) => {
        if (h?.id !== id || h.kind !== 'working') return h;
        if (r.kind === 'cancelled') return null;
        if (r.kind === 'busy') return { id, kind: 'note', text: 'The model is answering in the chat. Try again when it’s done.' };
        if (r.kind === 'none') return { id, kind: 'note', text: `No good suggestion this time${r.reason ? ` (${r.reason})` : ''}. Try again, or say more in a comment.` };
        const now = current.current?.cells.find((c) => c.id === id)?.code;
        return now === cell.code ? { id, kind: 'preview', code: r.code, from: cell.code } : { id, kind: 'note', text: 'The cell changed while the code was being written. Ask again.' };
      });
    } catch (err) {
      setHelp({ id, kind: 'note', text: err instanceof Error ? err.message : 'The model stopped unexpectedly.' });
    }
  };
  const acceptCode = (h: { id: string; code: string; from: string }) => {
    const now = current.current?.cells.find((c) => c.id === h.id)?.code;
    if (now !== h.from) return setHelp({ id: h.id, kind: 'note', text: 'The cell changed, so the suggestion was dropped. Ask again.' });
    patchCell(h.id, { code: h.code });
    setHelp(null);
  };

  const addCell = (after: number) => {
    const cells = [...current.current.cells];
    const cell = { id: newCellId(), code: '' };
    cells.splice(after + 1, 0, cell);
    commit({ cells });
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-cell-code="${cell.id}"]`)?.focus());
  };
  const deleteCell = (cellId: string) => {
    const cells = current.current.cells.filter((c) => c.id !== cellId);
    forgetNames(names.current.get(cellId)?.defs.filter((d) => !d.startsWith('_')) ?? []);
    names.current.delete(cellId);
    commit(cells.length ? { cells } : emptyNotebook());
  };

  const exportAs = async (kind: 'py' | 'ipynb' | 'html' | 'pdf') => {
    const a = latest.current ?? doc;
    const book = current.current;
    if (kind === 'py') {
      // The cells' names come from Python's own parser.
      if (!(await ensurePython())) return;
      try {
        const analysis = await analyzeCells(book.cells.map((c) => ({ id: c.id, code: c.code })));
        return downloadText(fileName(a.title, 'py'), toMarimo(book, new Map(analysis.map((x) => [x.id, x]))), 'text/x-python;charset=utf-8');
      } catch (err) {
        return setMessage(err instanceof Error ? err.message : String(err));
      }
    }
    const v = python.value;
    if (kind === 'ipynb') return downloadText(fileName(a.title, 'ipynb'), toIpynb(book, v.kind === 'ready' ? v.version : undefined), 'application/x-ipynb+json');
    const body = notebookHtml(a.title, book);
    if (kind === 'html') return downloadText(fileName(a.title, 'html'), htmlPage(a.title, body), 'text/html;charset=utf-8');
    printHtml(a.title, body);
  };

  const py = python.value;
  return (
    <div class="page doc-page notebook-page">
      <ArtifactBar
        doc={doc}
        status={status}
        flush={flush}
        onDelete={() => void deleteIt((latest.current ?? doc).title)}
        onError={setMessage}
        onTitle={(title) => change({ title })}
        actions={
          running ? (
            <button type="button" class="btn small" onClick={() => stopPython()}>
              Stop
            </button>
          ) : (
            <button type="button" class="btn small primary" onClick={() => void run('all')}>
              Run all
            </button>
          )
        }
      >
        <button type="button" onClick={() => void exportAs('py')}>
          marimo notebook (.py)
        </button>
        <button type="button" onClick={() => void exportAs('ipynb')}>
          Jupyter notebook (.ipynb)
        </button>
        <button type="button" onClick={() => void exportAs('html')}>
          Web page (.html)
        </button>
        <button type="button" onClick={() => void exportAs('pdf')}>
          PDF (print)…
        </button>
      </ArtifactBar>
      {message && (
        <p class="doc-message" role="alert">
          {message}{' '}
          <button type="button" class="link-btn inline" onClick={() => setMessage(null)}>
            Dismiss
          </button>
        </p>
      )}
      <div class="page-body notebook-body">
        <p class="hint notebook-status" role="status">
          {pythonPackages.value.length
            ? packagesStatus(pythonPackages.value)
            : py.kind === 'ready'
            ? `Python ${py.version}, on this device.`
            : py.kind === 'loading'
              ? 'Starting Python…'
              : py.kind === 'error'
                ? `Python stopped: ${py.message}`
                : `Python starts when you run a cell (about ${PYTHON_MB} MB the first time).`}{' '}
          Each name is defined in one cell; running a cell runs the cells that use its names too. Shift+Enter runs a cell.
        </p>
        <ol class="cells">
          {nb.cells.map((c, i) => (
            <li key={c.id} class={`cell${running === c.id ? ' running' : ''}`}>
              <div class="cell-head">
                <span class="cell-label">[{i + 1}]</span>
                <button type="button" class="btn small" disabled={!!running} onClick={() => void run([c.id])} aria-label={`Run cell ${i + 1}`}>
                  ▶ Run
                </button>
                {canHelp && (
                  <button
                    type="button"
                    class="btn small"
                    disabled={!canSuggest(c.code) || help?.kind === 'working' || generating.value}
                    title={canSuggest(c.code) ? undefined : 'Write a comment saying what the cell should do first'}
                    onClick={() => void askCode(c.id)}
                    aria-label={`Write the code for cell ${i + 1}`}
                  >
                    <SparkIcon /> Write
                  </button>
                )}
                <button type="button" class="icon-btn small" disabled={!!running} onClick={() => deleteCell(c.id)} aria-label={`Delete cell ${i + 1}`}>
                  <TrashIcon size={16} />
                </button>
              </div>
              <label class="sr-only" for={`code-${c.id}`}>
                Cell {i + 1} code
              </label>
              <textarea
                id={`code-${c.id}`}
                data-cell-code={c.id}
                class="cell-code"
                spellcheck={false}
                autocapitalize="off"
                autocomplete="off"
                rows={Math.max(2, c.code.split('\n').length)}
                value={c.code}
                placeholder={i === 0 ? 'x = 21 * 2\nx' : ''}
                onInput={(e) => patchCell(c.id, { code: e.currentTarget.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.shiftKey || e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void run([c.id]);
                  } else if (e.key === 'Tab' && !e.shiftKey) {
                    // Indent with four spaces, as Python is written.
                    e.preventDefault();
                    const t = e.currentTarget;
                    t.setRangeText('    ', t.selectionStart, t.selectionEnd, 'end');
                    patchCell(c.id, { code: t.value });
                  }
                }}
              />
              {help?.id === c.id && (
                <div
                  class={`write-help-panel cell-help${help.kind === 'preview' ? ' preview' : ''}`}
                  role={help.kind === 'preview' ? 'region' : 'status'}
                  aria-label={help.kind === 'preview' ? 'Suggested code' : undefined}
                >
                  {help.kind === 'working' && (
                    <>
                      <span>Writing code…</span>
                      <button type="button" class="btn small" onClick={() => (cancelCodeSuggestion(), setHelp(null))}>
                        Stop
                      </button>
                    </>
                  )}
                  {help.kind === 'note' && <span class="hint">{help.text}</span>}
                  {help.kind === 'preview' && (
                    <>
                      <p class="write-help-label">Suggested code: check it, then run the cell</p>
                      <div class="write-help-text md">
                        <Markdown text={'```python\n' + help.code + '\n```'} />
                      </div>
                      <div class="row">
                        <button type="button" class="btn small primary" onClick={() => acceptCode(help)}>
                          Accept
                        </button>
                        <button type="button" class="btn small" onClick={() => void askCode(c.id)}>
                          Try again
                        </button>
                        <button type="button" class="btn small" onClick={() => setHelp(null)}>
                          Dismiss
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              <CellOutput result={c.result} blocked={blocked[c.id]} />
              <button type="button" class="link-btn add-cell" onClick={() => addCell(i)}>
                <PlusIcon size={14} /> Cell
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function CellOutput({ result, blocked }: { result?: CellResult; blocked?: string }) {
  if (blocked) return <p class="cell-blocked">{blocked}</p>;
  if (!result) return null;
  return (
    <div class="cell-out">
      {result.stdout && <pre class="cell-stdout">{result.stdout}</pre>}
      {result.output && <pre class="cell-value">{result.output.text}</pre>}
      {result.error && <pre class="cell-error">{result.error}</pre>}
    </div>
  );
}

/** The notebook, code and outputs, for the web page and print exports. */
function notebookHtml(title: string, nb: Notebook): string {
  const cells = nb.cells
    .map((c) => {
      const r = c.result;
      const out = [r?.stdout, r?.output?.text, r?.error].filter(Boolean).map((t) => `<pre style="opacity:.85">${escapeHtml(t!)}</pre>`);
      return `<pre><code>${escapeHtml(c.code)}</code></pre>\n${out.join('\n')}`;
    })
    .join('\n<hr>\n');
  return `<h1>${escapeHtml(title)}</h1>\n${cells}`;
}

/**
 * A new notebook's contents from a marimo `.py` (read with Python's own parser, so Python starts)
 * or a Jupyter `.ipynb` file.
 */
export async function notebookFromFile(file: File): Promise<string> {
  const text = await file.text();
  if (/\.ipynb$/i.test(file.name)) return serializeNotebook(fromIpynb(text));
  if (!confirmPython()) throw new Error('Reading a marimo file needs Python, which wasn’t started.');
  const cells = await parseMarimo(text);
  return serializeNotebook({ cells: cells.map((code) => ({ id: newCellId(), code })) });
}

/** Ask once before the first Python download. */
function confirmPython(): boolean {
  if (localStorage.getItem(OK_KEY) === '1') return true;
  if (!confirm(`Notebooks run Python on this device (Pyodide, about ${PYTHON_MB} MB, downloaded once and then kept for offline use). Start Python?`)) return false;
  try {
    localStorage.setItem(OK_KEY, '1');
  } catch {
    // Asked again next time.
  }
  return true;
}
