/**
 * Number formats: how a cell shows its number (1234.5 as "1,234.50", "12%" or "$1,234.50") without
 * changing the number itself, dates included (a date is a number of days, see dates.ts). Formats are kept as Excel format codes, so they go to and from
 * `.xlsx` as they are; only the codes offered here are understood, and any other shows the number
 * as it would be without a format.
 */
import { canonicalDateFormat, formatDate, parseDateFormat } from './dates';
import { MAX_COLS, MAX_ROWS, parseRef, refName } from './grid';

/** Cell name ("B2") → format code. */
export type Formats = Record<string, string>;

/** The formats offered, in order: their code, and what the menu shows (an example, which is short enough for a phone). */
export const FORMAT_CHOICES: { code: string; label: string }[] = [
  { code: '', label: 'Auto' },
  { code: '0', label: '1235' },
  { code: '#,##0', label: '1,235' },
  { code: '#,##0.00', label: '1,234.56' },
  { code: '0%', label: '12%' },
  { code: '0.0%', label: '12.3%' },
  { code: '$#,##0.00', label: '$1,234.56' },
  { code: '€#,##0.00', label: '€1,234.56' },
  { code: '£#,##0.00', label: '£1,234.56' },
  { code: '¥#,##0', label: '¥1,235' },
  { code: 'yyyy-mm-dd', label: '2027-01-31' },
  { code: 'd mmm yyyy', label: '31 Jan 2027' },
  { code: 'mmm d, yyyy', label: 'Jan 31, 2027' },
  { code: 'm/d/yyyy', label: '1/31/2027' },
  { code: 'd/m/yyyy', label: '31/1/2027' },
  { code: 'h:mm', label: '13:30' },
  { code: 'h:mm AM/PM', label: '1:30 PM' },
  { code: 'yyyy-mm-dd h:mm', label: '2027-01-31 13:30' },
];

/** Whether a code is one this app shows: a number format or a date one. */
export function knownFormat(code: string): boolean {
  return parseFormat(code) !== null || parseDateFormat(code) !== null;
}

interface Parsed {
  prefix: string;
  grouping: boolean;
  decimals: number;
  percent: boolean;
}

const CODE = /^([$€£¥]?)(#,##0|0)(?:\.(0{1,6}))?(%?)$/;

/** A format code this app understands, read; null for any other (it then shows as Automatic). */
export function parseFormat(code: string): Parsed | null {
  // Excel writes a currency symbol quoted or escaped at times: "\$#,##0.00", "[$€]#,##0.00".
  const plain = code.replace(/^\[\$([$€£¥])(?:-[0-9A-Fa-f]+)?\]/, '$1').replace(/^\\([$€£¥])/, '$1').replace(/^"([$€£¥])"/, '$1');
  const m = CODE.exec(plain);
  if (!m) return null;
  return { prefix: m[1] ?? '', grouping: m[2] === '#,##0', decimals: (m[3] ?? '').length, percent: m[4] === '%' };
}

/**
 * A number through a format code, or null when the code isn't one this app understands (the cell
 * then shows the number as usual). Kept apart from the formula engine, which loads with a sheet.
 */
export function formatNumberAs(v: number, code: string | undefined): string | null {
  const f = code ? parseFormat(code) : null;
  if (!f && code) return formatDate(v, code);
  if (!f || !Number.isFinite(v)) return null;
  const n = f.percent ? v * 100 : v;
  // en-US grouping and decimal point, as format codes write them; rounding half away from zero, as Excel does.
  const rounded = roundHalfUp(Math.abs(n), f.decimals);
  // A huge number scaled past what a double holds shows as it would without a format, not as ∞.
  if (!Number.isFinite(n) || !Number.isFinite(rounded)) return null;
  const body = formatter(f.decimals, f.grouping).format(rounded);
  const zero = /^[0.,]+$/.test(body);
  return `${n < 0 && !zero ? '-' : ''}${f.prefix}${body}${f.percent ? '%' : ''}`;
}

/** One formatter per number of decimals and grouping: a grid shows many cells on each render. */
const formatters = new Map<string, Intl.NumberFormat>();
function formatter(decimals: number, grouping: boolean): Intl.NumberFormat {
  const key = `${decimals}|${grouping}`;
  let nf = formatters.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouping });
    formatters.set(key, nf);
  }
  return nf;
}

function roundHalfUp(x: number, decimals: number): number {
  const scale = 10 ** decimals;
  const scaled = x * scale;
  // Nothing to round: kept as it is, so a long whole number keeps every digit.
  if (Number.isInteger(scaled)) return x;
  // Past 15 significant digits a double has no digits to correct, so it rounds as it is.
  if (scaled >= 1e15) return Math.round(scaled) / scale;
  // 15 significant digits first, so 1.005 (stored a hair below) rounds as written.
  return Math.round(Number(scaled.toPrecision(15))) / scale;
}

/** As many formats as the sheet has cells, so every map the editor saves is restored whole. */
const MAX_FORMATS = MAX_COLS * MAX_ROWS;

/** Formats read from storage or a backup: only valid cell names and codes this app understands. */
export function cleanFormats(v: unknown): Formats | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Formats = {};
  let n = 0;
  for (const [ref, code] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_FORMATS) break;
    if (typeof code !== 'string' || code.length > 40 || !knownFormat(code)) continue;
    const at = parseRef(ref);
    if (!at || at.c >= MAX_COLS || at.r >= MAX_ROWS) continue;
    // The name the grid looks cells up by: "a01" and "$A$1" are both A1.
    out[refName(at.c, at.r)] = code;
    n++;
  }
  return n ? out : undefined;
}

/** `formats` with the cell `ref` set to `code`, or cleared when `code` is empty. */
export function withFormat(formats: Formats | undefined, ref: string, code: string): Formats | undefined {
  return withFormats(formats, [ref], code);
}

/** `formats` with each of `refs` set to `code`, or cleared when `code` is empty, in one copy. */
export function withFormats(formats: Formats | undefined, refs: string[], code: string): Formats | undefined {
  const next = { ...(formats ?? {}) };
  for (const ref of refs) {
    if (code) next[ref] = code;
    else delete next[ref];
  }
  return Object.keys(next).length ? next : undefined;
}

/** A code this app understands, written the way the menu writes it (`"€"#,##0.00` → `€#,##0.00`), or null. */
export function canonicalFormat(code: string): string | null {
  const f = parseFormat(code);
  if (!f) return canonicalDateFormat(code);
  return `${f.prefix}${f.grouping ? '#,##0' : '0'}${f.decimals ? `.${'0'.repeat(f.decimals)}` : ''}${f.percent ? '%' : ''}`;
}

/** Excel's own number formats, by id, for the codes here: a file may name one by id alone. */
export const BUILTIN_FORMATS: Record<number, string> = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  // The dates and times (14 and 22 follow the reader's locale in Excel; these are its US forms).
  14: 'm/d/yyyy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yyyy h:mm',
};

/** A code as written into an `.xlsx` file: a currency sign other than `$` in quotes, as Excel expects. */
export function xlsxFormatCode(code: string): string {
  return code.replace(/^([€£¥])/, '"$1"');
}
