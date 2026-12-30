import { useEffect, useRef, useState } from 'preact/hooks';
import { downloadText, escapeHtml, fileName, htmlPage, printHtml } from '../artifacts/export';
import { emptyNotebook, fromIpynb, isStale, newCellId, parseNotebook, savedCharts, serializeNotebook, tableHtml, tableNote, toIpynb, toMarimo, type Notebook, type NotebookCell } from '../notebook/format';
import { affected, buildGraph, readersOf } from '../notebook/graph';
import type { CellResult, OutputTable } from '../notebook/protocol';
import {
  analyzeCells,
  forgetNames,
  importedModules,
  parseMarimo,
  python,
  pythonPackages,
  PYTHON_MB,
  PythonLost,
  PythonStopped,
  runCell,
  startPython,
  stopPython,
  type Analysis,
} from '../notebook/python';
import { packagesStatus, pypiPackages } from '../notebook/packages';
import { canSuggest, roughDefs } from '../notebook/assist';
import { cancelCodeSuggestion, explainError, suggestCode } from '../notebook/code-help';
import { paramsB } from '../llm/catalog';
import { engine, generating, loadedModel } from '../llm/engine';
import { ArtifactBar } from './artifacts/ArtifactBar';
import { useArtifact } from './artifacts/useArtifact';
import { BackIcon, PlusIcon, SparkIcon, TrashIcon } from './icons';
import { Markdown } from './Markdown';
import { closeArtifact } from './nav';

/** Code from the model needs a model that can write it: about a billion parameters. */
const CODE_MIN_PARAMS = 1;

/** Code in a Markdown fence longer than any run of backticks inside it, so nothing closes it early. */
function fencedPython(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}python\n${code}\n${fence}`;
}

type CodeHelp =
  | { id: string; kind: 'working'; what?: string }
  | { id: string; kind: 'preview'; code: string; from: string; others: string }
  | { id: string; kind: 'note'; text: string }
  /** Why the cell failed, in the model's words, for the code `from`. */
  | { id: string; kind: 'explain'; text: string; from: string; error: string };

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
  /** The names each cell last gave Python, so a name it no longer defines can be dropped. */
  const published = useRef(new Map<string, string[]>());
  /** Cells whose last run failed or didn't happen, so the cells reading them wait, run to run. */
  const failing = useRef(new Set<string>());
  // Cells added since the notebook was opened: one of these that never ran defined nothing.
  const fresh = useRef(new Set<string>());
  /** The names each cell defined when its code last parsed, kept while it doesn't, so the cells
   * reading them wait until it parses again or is deleted. */
  const lastDefs = useRef(new Map<string, string[]>());
  /** The code each cell last ran without an error in the Python that's running now, so a cell
   * whose code changed since runs again before the cells reading it. */
  const ranCode = useRef(new Map<string, string>());
  const busy = useRef(false);
  /** The latest notebook, so results arriving one by one don't overwrite each other. */
  const current = useRef<Notebook>({ cells: [] });
  const [help, setHelp] = useState<CodeHelp | null>(null);
  /** Which Write request is current: an older one's answer never replaces a newer one's. */
  const helpSeq = useRef(0);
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
    // A new Python holds no names yet, so no cell has run in it.
    ranCode.current.clear();
    try {
      await startPython();
      return true;
    } catch (err) {
      if (err instanceof PythonStopped) return false;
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
      // The code that was analyzed is the code that runs, even if a cell is edited meanwhile.
      const code = new Map(cells.map((c) => [c.id, c.code]));
      // A cell deleted while this was being worked out takes no part in the run.
      const analysis = (await analyzeCells(cells.map((c) => ({ id: c.id, code: c.code })))).filter((a) =>
        current.current.cells.some((c) => c.id === a.id),
      );
      names.current = new Map(analysis.map((a) => [a.id, a]));
      // A name a cell no longer defines goes from Python, so no cell still reads its old value.
      const forgotten: string[] = [];
      for (const a of analysis) {
        const before = published.current.get(a.id) ?? [];
        const now = new Set(a.error ? [] : a.defs);
        const dropped = before.filter((d) => !now.has(d));
        forgetNames(dropped);
        forgotten.push(...dropped);
        // Python no longer holds what it ran, whatever its code is now.
        if (dropped.length) ranCode.current.delete(a.id);
        published.current.set(a.id, before.filter((d) => now.has(d)));
        if (!a.error) lastDefs.current.set(a.id, a.defs.filter((d) => !d.startsWith('_')));
      }
      // The cells that read a forgotten name, and those downstream of them, lose their outputs
      // and run again before anything that reads them, wherever this run goes.
      const orphaned = readersOf(analysis, forgotten);
      for (const id of orphaned) ranCode.current.delete(id);
      const graph = buildGraph(analysis.filter((a) => !a.error));
      const why: Blocked = {};
      for (const a of analysis) if (a.error) why[a.id] = a.error;
      for (const [cid, e] of graph.errors) why[cid] = e;
      // Cells downstream of an error don't run, and say so rather than keep an old output.
      for (const c of cells) if (!why[c.id] && !graph.order.includes(c.id)) why[c.id] = 'Didn’t run: a cell it reads from has an error.';
      // So do cells reading a name that only a cell which doesn't parse defined.
      const definedNow = new Set(analysis.flatMap((a) => (a.error ? [] : a.defs)));
      const heldBack = new Set(analysis.flatMap((a) => (a.error ? (lastDefs.current.get(a.id) ?? []) : [])).filter((d) => !definedNow.has(d)));
      for (const a of analysis) if (!why[a.id] && !a.error && a.refs.some((r) => heldBack.has(r))) why[a.id] = 'Didn’t run: a cell it reads from has an error.';
      // And everything downstream of a cell that can't run.
      const todo = Object.keys(why);
      while (todo.length) {
        for (const ch of graph.children.get(todo.pop()!) ?? []) {
          if (why[ch]) continue;
          why[ch] = 'Didn’t run: a cell it reads from has an error.';
          todo.push(ch);
        }
      }
      // A cell reads what the cells above it hold in Python now: any of those whose code changed
      // since it last ran, or that hasn't run in this Python, runs first, as marimo does.
      // That holds for every cell the run takes in, so the plan grows until none of them reads
      // an outdated cell that isn't in it.
      let order = graph.order;
      if (ids !== 'all') {
        const seeds = new Set(ids.filter((x) => !why[x]));
        const seen = new Set<string>();
        for (;;) {
          order = affected(graph, [...seeds]);
          const up = order.filter((x) => !seen.has(x));
          const before = seeds.size;
          while (up.length) {
            const cid = up.pop()!;
            if (seen.has(cid)) continue;
            seen.add(cid);
            for (const p of graph.parents.get(cid) ?? []) {
              if (ranCode.current.get(p) !== code.get(p)) seeds.add(p);
              up.push(p);
            }
          }
          if (seeds.size === before) break;
        }
      }
      // A cell that can't run shows why, never an output from before, whichever cells were asked for:
      // cleared in one update, and the reasons shown now, so a Stop partway still leaves them.
      // Cells about to run lose theirs too: a Stop partway restarts Python, and their outputs
      // would no longer match it.
      const stale = new Set([...order, ...Object.keys(why), ...orphaned]);
      if (current.current.cells.some((c) => stale.has(c.id) && c.result)) {
        const next = { cells: current.current.cells.map((c) => (stale.has(c.id) && c.result ? { ...c, result: undefined } : c)) };
        current.current = next;
        commit(next);
      }
      setBlocked({ ...why });
      for (const cid of Object.keys(why)) failing.current.add(cid);
      for (const cid of order) {
        const a = names.current.get(cid)!;
        const source = code.get(cid);
        if (source === undefined || !current.current.cells.some((c) => c.id === cid)) continue;
        // A parent that failed, now or in an earlier run it isn't part of, keeps this cell waiting.
        if (why[cid] || [...graph.parents.get(cid)!].some((p) => why[p] || failing.current.has(p))) {
          failing.current.add(cid);
          why[cid] = 'Didn’t run: a cell it reads from has an error.';
          patchCell(cid, { result: undefined });
          setBlocked({ ...why });
          continue;
        }
        setRunning(cid);
        let result: CellResult;
        try {
          result = await runCell(source, a.refs, a.defs);
        } catch (err) {
          if (err instanceof PythonStopped || err instanceof PythonLost) ranCode.current.clear();
          if (err instanceof PythonStopped) {
            setMessage('Stopped. Python restarted, so the names cells defined are gone: Run all builds them again.');
            return;
          }
          if (err instanceof PythonLost) {
            setMessage(`${err.message} Python restarts with the next run, without the names cells defined: Run all builds them again.`);
            return;
          }
          result = { stdout: '', output: null, error: err instanceof Error ? err.message : String(err) };
        }
        if (result.error) {
          failing.current.add(cid);
          ranCode.current.delete(cid);
        } else {
          failing.current.delete(cid);
          ranCode.current.set(cid, source);
        }
        published.current.set(cid, a.defs.filter((d) => !d.startsWith('_')));
        delete why[cid];
        // The result belongs to the code that ran: if the cell was edited meanwhile, it isn't shown.
        if (current.current.cells.find((c) => c.id === cid)?.code === source) patchCell(cid, { result, ran: source });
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
    // The other cells as the request reads them: Accept checks they're still the same.
    const snapshot = otherCode(id);
    const token = ++helpSeq.current;
    const mine = () => helpSeq.current === token;
    setHelp({ id, kind: 'working' });
    try {
      const defined = await definedBy(others);
      if (!mine()) return;
      const r = await suggestCode({ cell: cell.code, defined, others: others.map((c) => c.code) });
      if (!mine()) return;
      setHelp((h) => {
        if (h?.id !== id || h.kind !== 'working') return h;
        if (r.kind === 'cancelled') return null;
        if (r.kind === 'busy') return { id, kind: 'note', text: 'The model is answering in the chat. Try again when it’s done.' };
        if (r.kind === 'none') return { id, kind: 'note', text: `No good suggestion this time${r.reason ? ` (${r.reason})` : ''}. Try again, or say more in a comment.` };
        const now = current.current?.cells.find((c) => c.id === id)?.code;
        return now === cell.code
          ? { id, kind: 'preview', code: r.code, from: cell.code, others: snapshot }
          : { id, kind: 'note', text: 'The cell changed while the code was being written. Ask again.' };
      });
    } catch (err) {
      if (!mine()) return;
      setHelp((h) => (h?.id === id && h.kind === 'working' ? { id, kind: 'note', text: err instanceof Error ? err.message : 'The model stopped unexpectedly.' } : h));
    }
  };
  /** Notebook help for a cell that failed: the model says why, in a few sentences. */
  const askWhy = async (id: string) => {
    const cells = current.current?.cells ?? [];
    const cell = cells.find((c) => c.id === id);
    const error = cell?.result?.error;
    if (!cell || !error) return;
    const token = ++helpSeq.current;
    const mine = () => helpSeq.current === token;
    setHelp({ id, kind: 'working', what: 'Looking at the error…' });
    try {
      const defined = await definedBy(cells.filter((c) => c.id !== id));
      if (!mine()) return;
      const r = await explainError({ cell: cell.code, error, defined });
      if (!mine()) return;
      setHelp((h) => {
        if (h?.id !== id || h.kind !== 'working') return h;
        if (r.kind === 'cancelled') return null;
        if (r.kind === 'busy') return { id, kind: 'note', text: 'The model is answering in the chat. Try again when it’s done.' };
        if (r.kind === 'none') return { id, kind: 'note', text: `No explanation this time${r.reason ? ` (${r.reason})` : ''}. Try again.` };
        // A run meanwhile replaced the error, even with the code unchanged: this explains the old one.
        const now = current.current?.cells.find((c) => c.id === id)?.result?.error;
        if (now !== error) return { id, kind: 'note', text: 'The cell ran again while the model was looking. Ask again.' };
        return { id, kind: 'explain', text: r.text, from: cell.code, error };
      });
    } catch (err) {
      if (!mine()) return;
      setHelp((h) => (h?.id === id && h.kind === 'working' ? { id, kind: 'note', text: err instanceof Error ? err.message : 'The model stopped unexpectedly.' } : h));
    }
  };
  /** The other cells' code, to tell whether the names they define may have changed. */
  const otherCode = (id: string) => JSON.stringify((current.current?.cells ?? []).filter((c) => c.id !== id).map((c) => c.code));
  /** The names the other cells define: Python's own reading when it's running, else a close guess. */
  const definedBy = async (others: { id: string; code: string }[]): Promise<string[]> => {
    if (python.value.kind !== 'ready') return others.flatMap((c) => roughDefs(c.code));
    const found = await analyzeCells(others.map((c) => ({ id: c.id, code: c.code })));
    return others.flatMap((c, i) => {
      const a = found[i];
      return !a || a.error ? roughDefs(c.code) : a.defs.filter((d) => !d.startsWith('_'));
    });
  };
  const stopHelp = () => {
    helpSeq.current++;
    cancelCodeSuggestion();
    setHelp(null);
  };
  const acceptCode = (h: { id: string; code: string; from: string; others: string }) => {
    const now = current.current?.cells.find((c) => c.id === h.id)?.code;
    if (now !== h.from) return setHelp({ id: h.id, kind: 'note', text: 'The cell changed, so the suggestion was dropped. Ask again.' });
    if (otherCode(h.id) !== h.others) return setHelp({ id: h.id, kind: 'note', text: 'Other cells changed, so the suggestion may clash with them. Ask again.' });
    patchCell(h.id, { code: h.code });
    setHelp(null);
  };

  const addCell = (after: number) => {
    const cells = [...current.current.cells];
    const cell = { id: newCellId(), code: '' };
    fresh.current.add(cell.id);
    cells.splice(after + 1, 0, cell);
    commit({ cells });
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-cell-code="${cell.id}"]`)?.focus());
  };
  const deleteCell = (cellId: string) => {
    if (help?.id === cellId) stopHelp();
    // The cells that read its names lose their outputs with them. Before the first run (a
    // notebook just opened) what it defines and what they read aren't known yet, so any output
    // that might have come from it goes.
    const known = names.current.get(cellId);
    const gone = new Set([...(published.current.get(cellId) ?? []), ...(known?.error ? [] : (known?.defs ?? []))]);
    // Its saved outputs may have come from code it no longer shows (even if it's blank now), so
    // only a cell added since opening, which hasn't run, is known to have defined nothing.
    const unknown = !known && !fresh.current.has(cellId);
    // Its readers, their readers and so on: each one's own names are out of date too. They run
    // again before anything that reads them.
    const hit = readersOf(names.current.values(), gone, cellId);
    for (const id of hit) ranCode.current.delete(id);
    const stale = (c: NotebookCell) => unknown || hit.has(c.id);
    const cells = current.current.cells.filter((c) => c.id !== cellId).map((c) => (c.result && stale(c) ? { ...c, result: undefined } : c));
    // Another cell defining one of those names (a duplicate) loses it too, so it runs again
    // before its readers, which also clears its duplicate error.
    for (const [id, a] of names.current) if (id !== cellId && a.defs.some((d) => gone.has(d))) ranCode.current.delete(id);
    forgetNames([...gone]);
    ranCode.current.delete(cellId);
    fresh.current.delete(cellId);
    published.current.delete(cellId);
    failing.current.delete(cellId);
    lastDefs.current.delete(cellId);
    names.current.delete(cellId);
    commit(cells.length ? { cells } : emptyNotebook());
  };

  const exportAs = async (kind: 'py' | 'ipynb' | 'html' | 'pdf') => {
    const a = latest.current ?? doc;
    const book = current.current;
    if (kind === 'py') {
      // The cells' names come from Python's own parser.
      try {
        if (!(await ensurePython())) return;
        const analysis = await analyzeCells(book.cells.map((c) => ({ id: c.id, code: c.code })));
        const packages = pypiPackages(await importedModules(book.cells.map((c) => c.code)));
        const v = python.value;
        const deps = { packages, python: v.kind === 'ready' ? v.version : undefined };
        return downloadText(fileName(a.title, 'py'), toMarimo(book, new Map(analysis.map((x) => [x.id, x])), deps), 'text/x-python;charset=utf-8');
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
  const chartsKept = savedCharts(nb);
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
          running || py.kind === 'loading' ? (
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
                  class={`write-help-panel cell-help${help.kind === 'preview' || help.kind === 'explain' ? ' preview' : ''}`}
                  role={help.kind === 'preview' || help.kind === 'explain' ? 'region' : 'status'}
                  aria-label={help.kind === 'preview' ? 'Suggested code' : help.kind === 'explain' ? 'Why the cell failed' : undefined}
                >
                  {help.kind === 'working' && (
                    <>
                      <span>{help.what ?? 'Writing code…'}</span>
                      <button type="button" class="btn small" onClick={stopHelp}>
                        Stop
                      </button>
                    </>
                  )}
                  {help.kind === 'note' && <span class="hint">{help.text}</span>}
                  {help.kind === 'explain' && (
                    <>
                      <p class="write-help-label">
                        {help.from !== c.code
                          ? 'Why it failed (the cell has changed since)'
                          : help.error !== c.result?.error
                            ? 'Why it failed (the cell has run again since)'
                            : 'Why it failed'}
                      </p>
                      <div class="write-help-text md">
                        <Markdown text={help.text} />
                      </div>
                      <div class="row">
                        <button type="button" class="btn small" onClick={() => setHelp(null)}>
                          Dismiss
                        </button>
                      </div>
                    </>
                  )}
                  {help.kind === 'preview' && (
                    <>
                      <p class="write-help-label">Suggested code: check it, then run the cell</p>
                      <div class="write-help-text md">
                        <Markdown text={fencedPython(help.code)} />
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
              <CellOutput result={c.result} blocked={blocked[c.id]} stale={isStale(c)} unsaved={!!c.result?.output?.png && !chartsKept.has(c.id)} />
              {canHelp && c.result?.error && !blocked[c.id] && !isStale(c) && (help?.id !== c.id || help.kind === 'note') && (
                <button
                  type="button"
                  class="btn small explain-error"
                  disabled={help?.kind === 'working' || generating.value}
                  onClick={() => void askWhy(c.id)}
                  aria-label={`Explain the error in cell ${i + 1}`}
                >
                  <SparkIcon /> Explain
                </button>
              )}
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

function CellOutput({ result, blocked, stale, unsaved }: { result?: CellResult; blocked?: string; stale: boolean; unsaved: boolean }) {
  if (blocked) return <p class="cell-blocked">{blocked}</p>;
  if (!result) return null;
  return (
    <div class={`cell-out${stale ? ' stale' : ''}`}>
      {stale && <p class="cell-stale">Edited since this ran: Run to update it.</p>}
      {result.stdout && <pre class="cell-stdout">{result.stdout}</pre>}
      {result.output?.png ? (
        <>
          <img class="cell-figure" src={`data:image/png;base64,${result.output.png}`} alt="Chart drawn by this cell" />
          {unsaved && <p class="hint">The notebook's charts are too big to save together, so this one shows only until you reload. Exports include it.</p>}
        </>
      ) : result.output?.table ? (
        <OutputTableView table={result.output.table} />
      ) : (
        result.output?.text && <pre class="cell-value">{result.output.text}</pre>
      )}
      {result.error && <pre class="cell-error">{result.error}</pre>}
    </div>
  );
}

/** A DataFrame or Series output: a table that scrolls sideways on a phone, the index as row headers. */
function OutputTableView({ table }: { table: OutputTable }) {
  const note = tableNote(table);
  return (
    <div class="cell-table">
      <div class="cell-table-scroll" tabIndex={0} role="region" aria-label="Table output">
        <table>
          <thead>
            <tr>
              {table.columns.map((c, i) => (
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) =>
                  j === 0 ? (
                    <th key={j} scope="row">
                      {c}
                    </th>
                  ) : (
                    <td key={j}>{c}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note && <p class="hint">{note}</p>}
    </div>
  );
}

/** The notebook, code and outputs, for the web page and print exports. */
function notebookHtml(title: string, nb: Notebook): string {
  const cells = nb.cells
    .map((c) => {
      const r = c.result;
      const pre = (t?: string | null) => (t ? `<pre style="opacity:.85">${escapeHtml(t)}</pre>` : '');
      const o = r?.output;
      const value = o?.png ? `<img alt="Chart" style="max-width:100%" src="data:image/png;base64,${o.png}">` : o?.table ? tableHtml(o.table) : pre(o?.text);
      const out = [pre(r?.stdout), value, pre(r?.error)].filter(Boolean);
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
