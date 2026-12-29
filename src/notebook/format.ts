/**
 * A notebook as stored: its cells, each with its code and the output of its last run, as JSON.
 * Exports: marimo's `.py` (cells as functions taking the names they read and returning those
 * they define) and Jupyter's `.ipynb`.
 */
import type { CellResult } from './protocol';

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

function cleanResult(v: unknown): CellResult | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === 'string' ? x.slice(0, MAX_OUT) : null);
  const out = r.output && typeof r.output === 'object' ? text((r.output as Record<string, unknown>).text) : null;
  return { stdout: text(r.stdout) ?? '', output: out === null ? null : { text: out }, error: text(r.error) };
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

export function serializeNotebook(nb: Notebook): string {
  return JSON.stringify({ cells: nb.cells });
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
        if (r?.output) outputs.push({ output_type: 'execute_result', execution_count: i + 1, data: { 'text/plain': lines(r.output.text) }, metadata: {} });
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
