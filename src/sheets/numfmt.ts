/**
 * Number formats: how a cell shows its number (1234.5 as "1,234.50", "12%" or "$1,234.50") without
 * changing the number itself. Formats are kept as Excel format codes, so they go to and from
 * `.xlsx` as they are; only the codes offered here are understood, and any other shows the number
 * as it would be without a format.
 */
import { parseRef } from './grid';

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
];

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
  if (!f || !Number.isFinite(v)) return null;
  const n = f.percent ? v * 100 : v;
  // en-US grouping and decimal point, as format codes write them; rounding half away from zero, as Excel does.
  const abs = Math.abs(n);
  const body = roundHalfUp(abs, f.decimals).toLocaleString('en-US', {
    minimumFractionDigits: f.decimals,
    maximumFractionDigits: f.decimals,
    useGrouping: f.grouping,
  });
  const zero = /^[0.,]+$/.test(body);
  return `${n < 0 && !zero ? '-' : ''}${f.prefix}${body}${f.percent ? '%' : ''}`;
}

function roundHalfUp(x: number, decimals: number): number {
  const scale = 10 ** decimals;
  // 15 significant digits first, so 1.005 (stored a hair below) rounds as written.
  return Math.round(Number((x * scale).toPrecision(15))) / scale;
}

const MAX_FORMATS = 20_000;

/** Formats read from storage or a backup: only valid cell names and codes this app understands. */
export function cleanFormats(v: unknown): Formats | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Formats = {};
  let n = 0;
  for (const [ref, code] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_FORMATS) break;
    if (typeof code !== 'string' || code.length > 40 || !parseRef(ref) || !parseFormat(code)) continue;
    out[ref.toUpperCase().replace(/\$/g, '')] = code;
    n++;
  }
  return n ? out : undefined;
}

/** `formats` with the cell `ref` set to `code`, or cleared when `code` is empty. */
export function withFormat(formats: Formats | undefined, ref: string, code: string): Formats | undefined {
  const next = { ...(formats ?? {}) };
  if (code) next[ref] = code;
  else delete next[ref];
  return Object.keys(next).length ? next : undefined;
}
