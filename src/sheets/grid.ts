/**
 * A spreadsheet's contents: a grid of what was typed in each cell (a number, text, or a formula
 * starting with "="), kept as CSV so the artifact stays readable text and opens in any other app.
 */

export type Grid = string[][];

export const DEFAULT_ROWS = 30;
export const DEFAULT_COLS = 8;
/** Enough for a phone-made sheet, small enough to keep every cell on screen cheap. */
export const MAX_ROWS = 1000;
export const MAX_COLS = 52;

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function colName(c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** "B12" (or "$B$12") → { c: 1, r: 11 }, or null. */
export function parseRef(ref: string): { c: number; r: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]!.toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  const r = Number(m[2]);
  if (r < 1) return null;
  return { c: c - 1, r: r - 1 };
}

export function refName(c: number, r: number): string {
  return `${colName(c)}${r + 1}`;
}

export function emptyGrid(rows = DEFAULT_ROWS, cols = DEFAULT_COLS): Grid {
  return Array.from({ length: rows }, () => Array<string>(cols).fill(''));
}

/** At least `rows` × `cols`, every row the same length, within the limits. */
export function padGrid(g: Grid, rows = DEFAULT_ROWS, cols = DEFAULT_COLS): Grid {
  const width = Math.min(MAX_COLS, Math.max(cols, ...g.map((r) => r.length)));
  const height = Math.min(MAX_ROWS, Math.max(rows, g.length));
  return Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => g[r]?.[c] ?? ''));
}

/** RFC 4180 CSV, also reading semicolon- or tab-separated files, as spreadsheets save them in some regions. */
export function parseCsv(text: string): Grid {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const sep = count('\t') > count(',') && count('\t') >= count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows: Grid = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function csvCell(s: string): string {
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The grid as CSV, trimmed of empty rows and columns at the end. */
export function toCsv(g: Grid): string {
  const t = trimGrid(g);
  return t.map((row) => row.map(csvCell).join(',')).join('\n');
}

/** Without the empty rows below and the empty columns to the right of what's filled in. */
export function trimGrid(g: Grid): Grid {
  let rows = g.length;
  while (rows > 0 && g[rows - 1]!.every((v) => v === '')) rows--;
  let cols = 0;
  for (let r = 0; r < rows; r++) {
    const row = g[r]!;
    for (let c = row.length - 1; c >= cols; c--) {
      if (row[c] !== '') {
        cols = c + 1;
        break;
      }
    }
  }
  return g.slice(0, rows).map((row) => Array.from({ length: cols }, (_, c) => row[c] ?? ''));
}
