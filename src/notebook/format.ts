/**
 * A notebook as stored: its cells, each with its code and the output of its last run, as JSON.
 * Exports: marimo's `.py` (cells as functions taking the names they read and returning those
 * they define) and Jupyter's `.ipynb`.
 */
import { MAX_CONTENT } from '../artifacts/store';
import type { CellOutput, CellResult, OutputTable } from './protocol';

export interface NotebookCell {
  id: string;
  code: string;
  result?: CellResult;
  /** The code `result` came from, so an output the cell's code no longer matches shows as such. */
  ran?: string;
}

export interface Notebook {
  cells: NotebookCell[];
}

const MAX_OUT = 20_000;

export function newCellId(): string {
  return crypto.randomUUID().slice(0, 8);
}

export function emptyNotebook(): Notebook {
  return { cells: [{ id: newCellId(), code: '' }] };
}

/** As the runtime caps them: a chart's PNG, and a table's rows, columns and cells. */
const MAX_PNG = 1_500_000;
const TABLE_ROWS = 50;
const TABLE_COLS = 31;
const TABLE_CELL = 201;

/** A cell's length as the runtime counts it, in code points (an emoji is one); the UTF-16 check first bounds the work. */
const fitsCell = (x: unknown) => typeof x === 'string' && x.length <= 2 * TABLE_CELL && (x.length <= TABLE_CELL || Array.from(x).length <= TABLE_CELL);
const cellTexts = (v: unknown, max: number): string[] | null => (Array.isArray(v) && v.length <= max && v.every(fitsCell) ? (v as string[]) : null);
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);

function cleanTable(v: unknown): OutputTable | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const t = v as Record<string, unknown>;
  const columns = cellTexts(t.columns, TABLE_COLS);
  if (!columns?.length || !Array.isArray(t.rows) || t.rows.length > TABLE_ROWS) return undefined;
  const rows = t.rows.map((r) => cellTexts(r, columns.length));
  if (rows.some((r) => r === null)) return undefined;
  return { columns, rows: rows as string[][], moreRows: count(t.moreRows), moreColumns: count(t.moreColumns) };
}

/** Well-formed base64 (whole groups of four, padding only at the end) of a PNG (its signature first). */
const isPngBase64 = (s: string) => s.startsWith('iVBORw0KGgo') && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s);

function cleanOutput(v: unknown): CellOutput | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.text !== 'string') return null;
  const out: CellOutput = { text: o.text.slice(0, MAX_OUT) };
  if (typeof o.png === 'string' && o.png.length <= MAX_PNG && isPngBase64(o.png)) out.png = o.png;
  const table = cleanTable(o.table);
  if (table) out.table = table;
  return out.text || out.png || out.table ? out : null;
}

function cleanResult(v: unknown): CellResult | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === 'string' ? x.slice(0, MAX_OUT) : null);
  return { stdout: text(r.stdout) ?? '', output: cleanOutput(r.output), error: text(r.error) };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A table output as HTML, every cell escaped. */
export function tableHtml(t: OutputTable): string {
  const head = `<tr>${t.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr>`;
  const body = t.rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th>${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`)).join('')}</tr>`).join('');
  return `<table><thead>${head}</thead><tbody>${body}</tbody></table>${tableNote(t) ? `<p>${escapeHtml(tableNote(t))}</p>` : ''}`;
}

/** "120 more rows and 4 more columns", or '' when the table is whole. */
export function tableNote(t: OutputTable): string {
  const parts = [t.moreRows ? `${t.moreRows} more row${t.moreRows === 1 ? '' : 's'}` : '', t.moreColumns ? `${t.moreColumns} more column${t.moreColumns === 1 ? '' : 's'}` : ''].filter(Boolean);
  return parts.length ? `${parts.join(' and ')} not shown` : '';
}

/** The stored notebook, or a new one if the text isn't one (an empty artifact, or damage). */
export function parseNotebook(content: string): Notebook {
  try {
    const v = JSON.parse(content) as { cells?: unknown };
    if (!Array.isArray(v.cells)) return emptyNotebook();
    const seen = new Set<string>();
    const cells = v.cells
      .filter((c): c is { id: string; code: string; result?: unknown; ran?: unknown } => !!c && typeof c.id === 'string' && typeof c.code === 'string')
      .filter((c) => !seen.has(c.id) && seen.add(c.id))
      .map((c): NotebookCell => {
        const result = cleanResult(c.result);
        if (!result) return { id: c.id, code: c.code };
        return typeof c.ran === 'string' ? { id: c.id, code: c.code, result, ran: c.ran } : { id: c.id, code: c.code, result };
      });
    return cells.length ? { cells } : emptyNotebook();
  } catch {
    return emptyNotebook();
  }
}

/**
 * Whether a cell's output came from code it no longer has: it was edited after it ran. A notebook
 * saved before outputs recorded their code doesn't say, so its outputs aren't marked.
 */
export function isStale(cell: NotebookCell): boolean {
  return !!cell.result && cell.ran !== undefined && cell.ran !== cell.code;
}

/** The notebook as saved, with the charts of only these cells. */
function serializeWith(nb: Notebook, kept: ReadonlySet<string>): string {
  if (!nb.cells.some((c) => c.result?.output?.png)) return JSON.stringify({ cells: nb.cells });
  const cells = nb.cells.map((c) => {
    const out = c.result?.output;
    if (!out?.png || kept.has(c.id)) return c;
    const output = { ...out };
    delete output.png;
    return { ...c, result: { ...c.result!, output } };
  });
  return JSON.stringify({ cells });
}

/** The store's limit for one document, less a margin. */
const SAVE_LIMIT = MAX_CONTENT - 1000;

/** The charts chosen for each notebook state, measured once. */
const chosen = new WeakMap<Notebook, ReadonlySet<string>>();

/** What a saved chart adds besides its data: `,"png":""`. */
const PNG_FIELD = ',"png":""'.length;

/**
 * The cells whose chart is saved with the notebook: in order, while the whole saved notebook
 * stays within `limit` (the store's limit for one document, less a margin), so code and text
 * always save. Charts past it show until a reload, and go into exports.
 */
export function savedCharts(nb: Notebook, limit = SAVE_LIMIT): ReadonlySet<string> {
  const kept = new Set<string>();
  // A notebook without charts keeps nothing, with no need to measure it.
  if (!nb.cells.some((c) => c.result?.output?.png)) return kept;
  // Notebooks are replaced, never changed in place, so a choice holds for the same object: saving
  // and rendering one state measure it once.
  const known = limit === SAVE_LIMIT ? chosen.get(nb) : undefined;
  if (known) return known;
  let left = limit - serializeWith(nb, kept).length;
  for (const c of nb.cells) {
    const png = c.result?.output?.png;
    if (png && png.length + PNG_FIELD <= left) {
      kept.add(c.id);
      left -= png.length + PNG_FIELD;
    }
  }
  if (limit === SAVE_LIMIT) chosen.set(nb, kept);
  return kept;
}

export function serializeNotebook(nb: Notebook): string {
  return serializeWith(nb, savedCharts(nb));
}

const indent = (code: string) =>
  code
    .split('\n')
    .map((l) => (l ? `    ${l}` : ''))
    .join('\n');

/**
 * The script metadata (PEP 723) that lets `uv run` or `marimo edit --sandbox` install what the
 * notebook needs: marimo, the packages its cells import, and the Python it was written for.
 */
function scriptHeader(packages: string[], python?: string): string {
  const minor = python && /^(\d+\.\d+)/.exec(python)?.[1];
  const deps = ['marimo', ...packages.filter((p) => p !== 'marimo')].map((p) => `#     "${p}",`);
  return ['# /// script', ...(minor ? [`# requires-python = ">=${minor}"`] : []), '# dependencies = [', ...deps, '# ]', '# ///', ''].join('\n');
}

/**
 * The notebook as a marimo app, which `marimo edit` opens and `python` runs. `packages` are the
 * PyPI packages its cells import, and `python` the version it ran on, for the script's header.
 */
export function toMarimo(
  nb: Notebook,
  names: Map<string, { defs: string[]; refs: string[] }>,
  deps: { packages: string[]; python?: string } = { packages: [] },
): string {
  // A cell's arguments are the names other cells define; anything else (a builtin) Python finds.
  const defined = new Set([...names.values()].flatMap((n) => n.defs));
  const cells = nb.cells.map((c) => {
    const n = names.get(c.id) ?? { defs: [], refs: [] };
    const args = n.refs.filter((r) => !r.startsWith('_') && defined.has(r)).sort();
    const outs = n.defs.filter((d) => !d.startsWith('_')).sort();
    const body = c.code.trim() ? indent(c.code.replace(/\s+$/, '')) : '    pass';
    const ret = outs.length === 1 ? `    return (${outs[0]},)` : outs.length ? `    return (${outs.join(', ')})` : '    return';
    return `@app.cell\ndef _(${args.join(', ')}):\n${body}\n${ret}\n`;
  });
  return `${scriptHeader(deps.packages, deps.python)}
import marimo

__generated_with = "0.16.0"
app = marimo.App()


${cells.join('\n\n')}

if __name__ == "__main__":
    app.run()
`;
}

const lines = (s: string) => s.split(/(?<=\n)/);

/** The notebook as Jupyter's `.ipynb`, outputs included. */
export function toIpynb(nb: Notebook, pythonVersion = '3.14'): string {
  return JSON.stringify(
    {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
        language_info: { name: 'python', version: pythonVersion },
      },
      cells: nb.cells.map((c, i) => {
        const outputs: unknown[] = [];
        const r = c.result;
        if (r?.stdout) outputs.push({ output_type: 'stream', name: 'stdout', text: lines(r.stdout) });
        if (r?.output) {
          const data: Record<string, unknown> = { 'text/plain': lines(r.output.text) };
          if (r.output.png) data['image/png'] = r.output.png;
          if (r.output.table) data['text/html'] = lines(tableHtml(r.output.table));
          outputs.push({ output_type: 'execute_result', execution_count: i + 1, data, metadata: {} });
        }
        if (r?.error) {
          const last = r.error.trim().split('\n').at(-1) ?? '';
          const [ename = 'Error', ...rest] = last.split(': ');
          outputs.push({ output_type: 'error', ename, evalue: rest.join(': '), traceback: r.error.split('\n') });
        }
        return { cell_type: 'code', id: c.id, metadata: {}, execution_count: r ? i + 1 : null, source: lines(c.code), outputs };
      }),
    },
    null,
    1,
  );
}

/**
 * A Jupyter notebook's cells: code cells as they are, Markdown cells as Python comments (cells
 * here are all code), outputs left behind: they come back when the notebook runs.
 */
export function fromIpynb(text: string): Notebook {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error('This isn’t a Jupyter notebook.');
  }
  const cells = (v as { cells?: unknown }).cells;
  if (!Array.isArray(cells)) throw new Error('This isn’t a Jupyter notebook.');
  const out: NotebookCell[] = [];
  for (const c of cells as { cell_type?: unknown; source?: unknown }[]) {
    const src = Array.isArray(c?.source) ? c.source.filter((x): x is string => typeof x === 'string').join('') : typeof c?.source === 'string' ? c.source : '';
    if (c?.cell_type === 'code') out.push({ id: newCellId(), code: src.replace(/\s+$/, '') });
    else if (c?.cell_type === 'markdown' && src.trim())
      out.push({
        id: newCellId(),
        code: src
          .replace(/\s+$/, '')
          .split('\n')
          .map((l) => (l ? `# ${l}` : '#'))
          .join('\n'),
      });
  }
  return out.length ? { cells: out } : emptyNotebook();
}
