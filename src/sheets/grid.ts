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

/** Sheets saved here are CSV with commas, whatever their cells hold. */
export function parseCsv(text: string): Grid {
  return readCsv(text, ',').grid;
}

/**
 * The separator a CSV file from elsewhere uses: comma, or semicolon or tab, as spreadsheets save
 * them in some regions. Counted on the first record, outside quoted fields.
 */
export function detectSeparator(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  // As in readCsv, a quote opens a quoted field only at the start of a cell; elsewhere it's text.
  let cellStart = true;
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else quoted = false;
      }
    } else if (ch === '"' && cellStart) quoted = true;
    else if (ch === '\n' || ch === '\r') break;
    else if (ch in counts) {
      counts[ch]!++;
      cellStart = true;
      continue;
    }
    cellStart = false;
  }
  const tab = counts['\t']!;
  const semi = counts[';']!;
  const comma = counts[',']!;
  return tab > comma && tab >= semi ? '\t' : semi > comma ? ';' : ',';
}

/**
 * RFC 4180 CSV with the given separator. With limits, cells past them aren't kept (so a huge file
 * costs no memory for them) and `cut` says some were left out.
 */
export function readCsv(text: string, sep: string, limits: { rows: number; cols: number } = { rows: Infinity, cols: Infinity }): { grid: Grid; cut: boolean } {
  const src = text.replace(/^\uFEFF/, '');
  const rows: Grid = [];
  let row: string[] = [];
  let col = 0;
  let cell = '';
  let quoted = false;
  let cut = false;
  const endCell = () => {
    if (col < limits.cols) row.push(cell);
    else if (cell !== '') cut = true;
    col++;
    cell = '';
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    col = 0;
  };
  for (let i = 0; i < src.length; i++) {
    if (rows.length >= limits.rows) {
      // Anything but blank lines from here on is more than the sheet holds.
      if (/\S/.test(src.slice(i))) cut = true;
      break;
    }
    const ch = src[i]!;
    // Past the last column kept, a cell's characters aren't kept either; only whether there were any.
    const keep = col < limits.cols;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          if (keep) cell += '"';
          else cut = true;
          i++;
        } else quoted = false;
      } else if (keep) cell += ch;
      else cut = true;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else if (keep) cell += ch;
    else cut = true;
  }
  if (rows.length < limits.rows && (cell !== '' || row.length || col > 0)) endRow();
  return { grid: rows, cut };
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

const REF = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\w(!])/y;
/** A sheet's name without quotes and its !, as formulas read it (Q1.2024!, Ventes_é!). */
const BARE_SHEET = /[\p{L}_][\p{L}\p{N}_.]*!/uy;

/**
 * A formula moved `dc` columns and `dr` rows, as a copy-paste moves it: relative references shift,
 * `$` parts stay, text in quotes is untouched, and a reference pushed off the sheet becomes #REF!.
 */
export function shiftFormula(src: string, dc: number, dr: number): string {
  if (!src.startsWith('=')) return src;
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '"') {
      const end = src.indexOf('"', i + 1);
      const stop = end < 0 ? src.length : end + 1;
      out += src.slice(i, stop);
      i = stop;
      continue;
    }
    // A sheet's name in quotes ('Q1 B2'!A1) is copied as it is; what follows the ! moves.
    if (ch === "'") {
      let j = i + 1;
      while (j < src.length && !(src[j] === "'" && src[j + 1] !== "'")) j += src[j] === "'" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    // A reference starts where a name can't be going on: not after a letter, digit, _ or . .
    // A sheet's name (Q1!A1) isn't one: the ! after it says so.
    const nameStart = !/[\p{L}\p{N}_.$]/u.test(src[i - 1] ?? '');
    // A whole sheet name is copied as it is, so its start (the Q1 of Q1.2024!) isn't taken for a cell.
    if (nameStart && /[\p{L}_]/u.test(ch)) {
      BARE_SHEET.lastIndex = i;
      if (BARE_SHEET.exec(src)) {
        out += src.slice(i, BARE_SHEET.lastIndex);
        i = BARE_SHEET.lastIndex;
        continue;
      }
    }
    if (/[A-Za-z$]/.test(ch) && nameStart) {
      REF.lastIndex = i;
      const m = REF.exec(src);
      if (m) {
        const [, cAbs, col, rAbs, row] = m as unknown as [string, string, string, string, string];
        let c = 0;
        for (const x of col.toUpperCase()) c = c * 26 + (x.charCodeAt(0) - 64);
        c -= 1;
        let r = Number(row) - 1;
        if (!cAbs) c += dc;
        if (!rAbs) r += dr;
        i = REF.lastIndex;
        if (c < 0 || r < 0 || c >= MAX_COLS || r >= MAX_ROWS) {
          // A range with an end off the sheet is lost whole, as in Excel: A2:#REF! wouldn't parse.
          out = out.replace(/\$?[A-Za-z]+\$?\d+:$/, '');
          // So is the sheet it was on: Costs!#REF! wouldn't parse either.
          out = out.replace(/(?:'(?:[^']|'')*'|[\p{L}_][\p{L}\p{N}_.]*)!$/u, '');
          if (src[i] === ':') {
            REF.lastIndex = i + 1;
            if (REF.exec(src)) i = REF.lastIndex;
          }
          out += '#REF!';
        } else out += `${cAbs}${colName(c)}${rAbs}${r + 1}`;
        continue;
      }
      // A word that isn't a reference (a function name such as LOG10): copy it whole.
      const word = /^[\p{L}_][\p{L}\p{N}_.]*/u.exec(src.slice(i))?.[0] ?? ch;
      out += word;
      i += word.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
