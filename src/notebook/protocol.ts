/** Messages between a notebook and its Python worker. */

/** A pandas DataFrame or Series as text: its first rows and columns, the index first. */
export interface OutputTable {
  columns: string[];
  rows: string[][];
  moreRows: number;
  moreColumns: number;
}

export interface CellOutput {
  text: string;
  /** A matplotlib chart, as base64 PNG. */
  png?: string;
  table?: OutputTable;
}

export interface CellResult {
  stdout: string;
  output: CellOutput | null;
  error: string | null;
  /** Set when the cell failed with ImportError (or ModuleNotFoundError, a kind of it). */
  importError?: boolean;
}

export type PyRequest =
  | { type: 'init'; indexURL: string; packageBaseUrl: string }
  | { type: 'analyze'; id: string; cells: { id: string; code: string }[] }
  | { type: 'run'; id: string; code: string; refs: string[]; defs: string[] }
  | { type: 'forget'; defs: string[] }
  | { type: 'parse-marimo'; id: string; source: string }
  /** The modules the cells import that aren't part of Python. */
  | { type: 'imports'; id: string; cells: string[] };

export type PyEvent =
  | { type: 'ready'; version: string }
  /** Packages a cell imports, being downloaded before it runs (empty once they're in). */
  | { type: 'packages'; names: string[] }
  | { type: 'init-error'; message: string }
  | { type: 'analyzed'; id: string; cells: { id: string; defs: string[]; refs: string[]; missing?: string[]; error?: string }[] }
  | { type: 'ran'; id: string; result: CellResult }
  | { type: 'parsed'; id: string; cells: string[] }
  | { type: 'imported'; id: string; modules: string[] }
  | { type: 'failed'; id: string; message: string };
