/**
 * Formulas, written the way Excel and other spreadsheets write them, so a sheet keeps working when
 * exported: `=SUM(A1:A5)*2`, `=IF(B2>10,"big","small")`, `=A1&" "&B1`. Precedence follows
 * Excel's: comparison, then `&`, then `+ -`, then `* /`, then `^`, then a leading minus, then `%`
 * (so `-2^2` is 4, as in Excel).
 */
import { dateFromText, daysInMonth, MAX_SERIAL, nowSerial, partsOf, serialOf, timeFromText, weekdayOf } from './dates';
import { parseRef, refName, type Grid } from './grid';

export class CellError {
  constructor(readonly code: '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#N/A' | '#NUM!' | '#NULL!' | '#CYCLE!' | '#ERROR!') {}
  toString(): string {
    return this.code;
  }
}

/** What a cell holds once worked out. null is an empty cell. */
export type Value = number | string | boolean | CellError | null;

type Node =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'err'; code: CellError['code'] }
  | { t: 'ref'; c: number; r: number; s?: string }
  | { t: 'range'; c1: number; r1: number; c2: number; r2: number; s?: string }
  | { t: 'neg'; x: Node }
  | { t: 'pct'; x: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'call'; name: string; args: Node[] }
  /** An argument left out between commas, `XLOOKUP(x,A:A,B:B,,1)`: read as an empty cell. */
  | { t: 'miss' };

type Token = { k: 'num'; v: number } | { k: 'str'; v: string } | { k: 'id'; v: string; s?: string } | { k: 'op'; v: string } | { k: 'err'; v: CellError['code'] };

// Error values written into a formula, as moving one off the sheet writes #REF!.
const ERROR_CODES = 'REF!|DIV\\/0!|VALUE!|NAME\\?|N\\/A|NUM!|NULL!';
const ERROR_LITERAL = new RegExp(`^#(?:${ERROR_CODES})`, 'i');
const ERROR_ONLY = new RegExp(`^#(?:${ERROR_CODES})$`, 'i');

/** Whether text is exactly one of the error values a formula can write, such as `#N/A`. */
export function isErrorCode(s: string): boolean {
  return ERROR_ONLY.test(s);
}

class ParseError extends Error {}

/** A sheet name that needs no quotes in a formula: Costs, Q1_totals, Données. */
const BARE_SHEET = /^[\p{L}_][\p{L}\p{N}_.]*/u;

/**
 * The sheet named at `i` before a `!`, quoted ('My sheet'!, with '' for an apostrophe) or not
 * (Costs!), and where what follows the `!` starts; or null when there's none there.
 */
function sheetPrefix(src: string, i: number): { name: string; end: number } | null {
  if (src[i] === "'") {
    let name = '';
    let j = i + 1;
    for (;;) {
      if (j >= src.length) return null;
      if (src[j] === "'") {
        if (src[j + 1] === "'") {
          name += "'";
          j += 2;
          continue;
        }
        break;
      }
      name += src[j++];
    }
    return src[j + 1] === '!' && name ? { name, end: j + 2 } : null;
  }
  const m = BARE_SHEET.exec(src.slice(i));
  return m && src[i + m[0].length] === '!' ? { name: m[0], end: i + m[0].length + 1 } : null;
}

/** A sheet's name as a formula writes it before the `!`: as it is when it can be, else in quotes. */
export function sheetRef(name: string): string {
  const bare = BARE_SHEET.exec(name)?.[0] === name && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^R\d*C\d*$/i.test(name) && !/^(?:TRUE|FALSE)$/i.test(name);
  return bare ? name : `'${name.replace(/'/g, "''")}'`;
}

/**
 * A formula with the sheets it names renamed: `rename` gives a sheet's new name, or undefined to
 * leave it. Text in quotes is left alone.
 */
export function renameSheetRefs(src: string, rename: (name: string) => string | undefined): string {
  if (!src.startsWith('=')) return src;
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < src.length && !(src[j] === '"' && src[j + 1] !== '"')) j += src[j] === '"' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    // A name starts where another can't be going on.
    if (!/[\p{L}\p{N}_.$]/u.test(src[i - 1] ?? '')) {
      const sheet = sheetPrefix(src, i);
      if (sheet) {
        const to = rename(sheet.name);
        out += to === undefined ? src.slice(i, sheet.end) : `${sheetRef(to)}!`;
        i = sheet.end;
        continue;
      }
      const word = BARE_SHEET.exec(src.slice(i))?.[0];
      if (word) {
        out += word;
        i += word.length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      out.push({ k: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new ParseError('Unclosed text');
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      out.push({ k: 'str', v: s });
      continue;
    }
    const err = ERROR_LITERAL.exec(src.slice(i));
    if (err) {
      out.push({ k: 'err', v: err[0].toUpperCase() as CellError['code'] });
      i += err[0].length;
      continue;
    }
    const sheet = sheetPrefix(src, i);
    if (sheet) {
      // Another sheet's cell or range: Costs!B2, 'My sheet'!A1:B3.
      const ref = /^\$?[A-Za-z]+\$?\d+(?::\$?[A-Za-z]+\$?\d+)?(?![\w.(!])/.exec(src.slice(sheet.end));
      if (!ref) throw new ParseError(`Expected a cell after ${sheet.name}!`);
      out.push({ k: 'id', v: ref[0], s: sheet.name });
      i = sheet.end + ref[0].length;
      continue;
    }
    const id = /^\$?[A-Za-z_][A-Za-z0-9_.]*\$?\d*(?::\$?[A-Za-z]+\$?\d+)?/.exec(src.slice(i));
    if (id) {
      out.push({ k: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    const op = /^(?:<>|<=|>=|[-+*/^&=<>(),;%:])/.exec(src.slice(i));
    if (op) {
      out.push({ k: 'op', v: op[0] });
      i += op[0].length;
      continue;
    }
    throw new ParseError(`Unexpected ${ch}`);
  }
  return out;
}

/** Parse a formula (without its leading "="). Throws on a mistake. */
export function parseFormula(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.k === 'op' && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ParseError(`Expected ${v}`);
    p++;
  };
  const LEVELS: string[][] = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];
  const binary = (level: number): Node => {
    if (level === LEVELS.length) return unary();
    let a = binary(level + 1);
    for (;;) {
      const t = peek();
      if (t?.k !== 'op' || !LEVELS[level]!.includes(t.v)) return a;
      p++;
      a = { t: 'bin', op: t.v, a, b: binary(level + 1) };
    }
  };
  const unary = (): Node => {
    if (isOp('-')) {
      p++;
      return { t: 'neg', x: unary() };
    }
    if (isOp('+')) {
      p++;
      return unary();
    }
    let x = primary();
    while (isOp('%')) {
      p++;
      x = { t: 'pct', x };
    }
    return x;
  };
  const primary = (): Node => {
    const t = toks[p++];
    if (!t) throw new ParseError('Formula ends too soon');
    if (t.k === 'num') return { t: 'num', v: t.v };
    if (t.k === 'str') return { t: 'str', v: t.v };
    if (t.k === 'err') return { t: 'err', code: t.v };
    if (t.k === 'op' && t.v === '(') {
      const x = binary(0);
      expect(')');
      return x;
    }
    if (t.k === 'id') {
      if (isOp('(') && t.s === undefined) {
        p++;
        const args: Node[] = [];
        if (!isOp(')')) {
          for (;;) {
            args.push(isOp(',') || isOp(';') || isOp(')') ? { t: 'miss' } : binary(0));
            if (isOp(',') || isOp(';')) p++;
            else break;
          }
        }
        expect(')');
        return { t: 'call', name: t.v.toUpperCase(), args };
      }
      const [from, to] = t.v.split(':');
      const a = parseRef(from!);
      const on = t.s === undefined ? {} : { s: t.s };
      if (to !== undefined) {
        const b = parseRef(to);
        if (!a || !b) throw new ParseError(`Not a range: ${t.v}`);
        return { t: 'range', c1: Math.min(a.c, b.c), r1: Math.min(a.r, b.r), c2: Math.max(a.c, b.c), r2: Math.max(a.r, b.r), ...on };
      }
      if (a) return { t: 'ref', c: a.c, r: a.r, ...on };
      if (t.s !== undefined) throw new ParseError(`Not a cell: ${t.v}`);
      const up = t.v.toUpperCase();
      if (up === 'TRUE' || up === 'FALSE') return { t: 'bool', v: up === 'TRUE' };
      return { t: 'call', name: `#NAME:${up}`, args: [] };
    }
    throw new ParseError(`Unexpected ${t.v}`);
  };
  const node = binary(0);
  if (p < toks.length) throw new ParseError(`Unexpected ${toks[p]!.k === 'op' ? toks[p]!.v : 'text'}`);
  return node;
}

/**
 * What was typed in a cell, as a value: numbers (also "12%", "1,234.5"), TRUE/FALSE, or text. A
 * leading apostrophe marks text, as in other spreadsheets: '=1+1, '00123 and 'TRUE stay text as
 * written.
 */
export function literal(raw: string): Value {
  return raw.startsWith("'") ? raw.slice(1) : asValue(raw);
}

/** Text read as a number or TRUE/FALSE where it is one. Unlike a cell, an apostrophe is kept. */
function asValue(raw: string): Value {
  const s = raw.trim();
  if (s === '') return null;
  if (/^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][-+]?\d+)?%?$/.test(s) && /\d/.test(s)) {
    const pct = s.endsWith('%');
    const n = Number(s.replace(/[,%]/g, ''));
    if (Number.isFinite(n)) return pct ? n / 100 : n;
  }
  const up = s.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return up === 'TRUE';
  // A date typed as year-month-day is its serial number, so dates add, subtract and sort.
  if (/^\d{4}[-/]/.test(s)) {
    const d = dateFromText(s);
    if (d) return d.serial;
  }
  // A time of day typed as hours and minutes is the fraction of a day it is.
  if (/^\d{1,2}:/.test(s)) {
    const t = timeFromText(s);
    if (t) return t.serial;
  }
  return raw;
}

const DATE_FUNCTIONS = new Set(['DATE', 'TODAY', 'EDATE', 'EOMONTH', 'WORKDAY', 'DATEVALUE']);
const autoFormats = new Map<string, string | undefined>();

/**
 * The format a cell shows with when it has none of its own: a typed date, or a formula whose
 * result is a date (`=TODAY()`, `=EDATE(A2,3)`, `=DATE(2027,1,31)+7`), shows as one, as in Excel.
 */
export function autoFormat(raw: string): string | undefined {
  if (!raw.startsWith('=')) {
    const d = /^\s*\d{4}[-/]/.test(raw) ? dateFromText(raw) : null;
    if (d) return d.time ? 'yyyy-mm-dd h:mm' : 'yyyy-mm-dd';
    const t = /^\s*\d{1,2}:/.test(raw) ? timeFromText(raw) : null;
    return t ? (t.seconds ? 'h:mm:ss' : 'h:mm') : undefined;
  }
  if (autoFormats.has(raw)) return autoFormats.get(raw);
  let node: Node | null;
  try {
    node = parseFormula(raw.slice(1));
  } catch {
    node = null;
  }
  const code = node ? dateFormatOf(node) : undefined;
  if (autoFormats.size > 2000) autoFormats.clear();
  autoFormats.set(raw, code);
  return code;
}

/** The date format a formula's result shows with: a date, or a date plus or minus days; a date minus a date is a count of days. */
function dateFormatOf(node: Node): string | undefined {
  if (node.t === 'call') return node.name === 'NOW' ? 'yyyy-mm-dd h:mm' : DATE_FUNCTIONS.has(node.name) ? 'yyyy-mm-dd' : undefined;
  if (node.t !== 'bin' || (node.op !== '+' && node.op !== '-')) return undefined;
  const a = dateFormatOf(node.a);
  const b = dateFormatOf(node.b);
  if (a && b) return undefined;
  return a ?? (node.op === '+' ? b : undefined);
}

const isErr = (v: unknown): v is CellError => v instanceof CellError;

function toNumber(v: Value): number | CellError {
  if (isErr(v)) return v;
  if (v === null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = asValue(v);
  return typeof n === 'number' ? n : new CellError('#VALUE!');
}

function toText(v: Value): string | CellError {
  if (isErr(v)) return v;
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return formatNumber(v);
  return v;
}

function toBool(v: Value): boolean | CellError {
  if (isErr(v)) return v;
  if (typeof v === 'boolean') return v;
  if (v === null) return false;
  if (typeof v === 'number') return v !== 0;
  const up = v.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return up === 'TRUE';
  return new CellError('#VALUE!');
}

/** A number as a cell shows it: up to 10 significant digits, no trailing zeros. */
export function formatNumber(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const s = Number(n.toPrecision(10));
  return Math.abs(s) >= 1e15 || (s !== 0 && Math.abs(s) < 1e-9) ? s.toExponential(6).replace(/\.?0+e/, 'e') : String(s);
}

/** A value as a cell shows it. */
export function display(v: Value): string {
  if (v === null) return '';
  const t = toText(v);
  return isErr(t) ? t.code : t;
}

type Arg = Value | Value[];

function compare(a: Value, b: Value): number {
  // Excel orders numbers before text before booleans; text compares case-blind.
  const rank = (v: Value) => (typeof v === 'number' || v === null ? 0 : typeof v === 'string' ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) {
    // An empty cell compares as 0 with numbers and "" with text.
    if (a === null && typeof b === 'string') return ''.localeCompare(b);
    if (b === null && typeof a === 'string') return a.localeCompare('');
    return ra - rb;
  }
  if (ra === 0) return (a === null ? 0 : (a as number)) - (b === null ? 0 : (b as number));
  if (ra === 1) return (a as string).toLowerCase().localeCompare((b as string).toLowerCase());
  return Number(a) - Number(b);
}

/** A SUMIF/COUNTIF criterion: ">5", "<>apple", "apple", 5. */
function criterion(c: Value): (v: Value) => boolean {
  if (typeof c === 'number' || typeof c === 'boolean') return (v) => v !== null && compare(v, c) === 0;
  // An error as the criterion counts the cells holding that error, as in Excel.
  if (isErr(c)) return (v) => isErr(v) && v.code === c.code;
  const s = c === null ? '' : c;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(s)!;
  const op = m[1] ?? '=';
  const target = asValue(m[2]!);
  const pattern = typeof target === 'string' && /[*?~]/.test(target) ? globPattern(target) : null;
  return (v) => {
    if (pattern) {
      const hit = typeof v === 'string' && globMatch(pattern, v.toLowerCase());
      return op === '<>' ? !hit : hit;
    }
    if (target === null) return op === '<>' ? v !== null && v !== '' : v === null || v === '';
    if (v === null || isErr(v)) return op === '<>';
    if (typeof target === 'number' && typeof v !== 'number') return op === '<>';
    const d = compare(v, target);
    return op === '=' ? d === 0 : op === '<>' ? d !== 0 : op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
  };
}

type Glob = { ch: string; any: boolean }[];

/** A criterion's pattern: `*` any run, `?` any one character, `~` before either (or ~) takes it as written. */
function globPattern(s: string): Glob {
  const out: Glob = [];
  const chars = [...s.toLowerCase()];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === '~' && i + 1 < chars.length && '*?~'.includes(chars[i + 1]!)) out.push({ ch: chars[++i]!, any: false });
    else out.push({ ch, any: ch === '*' || ch === '?' });
  }
  return out;
}

/**
 * Whether `text` matches the whole pattern. The usual greedy walk that returns only to the last `*`,
 * so the work stays within pattern length × text length, whatever the pattern (no regex backtracking).
 */
function globMatch(p: Glob, text: string): boolean {
  const t = [...text];
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (i < t.length) {
    const q = p[j];
    if (q && (q.any ? q.ch === '?' : q.ch === t[i])) {
      i++;
      j++;
    } else if (q?.any && q.ch === '*') {
      star = j++;
      mark = i;
    } else if (star >= 0) {
      j = star + 1;
      i = ++mark;
    } else return false;
  }
  while (p[j]?.any && p[j]!.ch === '*') j++;
  return j === p.length;
}

const flat = (args: Arg[]) => args.flatMap((a) => (Array.isArray(a) ? a : [a]));

/** Numbers among the arguments: in ranges only real numbers count; given directly, text that reads as one too. */
function numbers(args: Arg[]): number[] | CellError {
  const out: number[] = [];
  for (const a of args) {
    if (Array.isArray(a)) {
      for (const v of a) {
        if (isErr(v)) return v;
        if (typeof v === 'number') out.push(v);
      }
    } else if (a !== null) {
      const n = toNumber(a);
      if (isErr(n)) return n;
      out.push(n);
    }
  }
  return out;
}

const num = (f: (...n: number[]) => number) => (args: Arg[]) => {
  const n: number[] = [];
  for (const a of args) {
    if (Array.isArray(a)) return new CellError('#VALUE!');
    const v = toNumber(a);
    if (isErr(v)) return v;
    n.push(v);
  }
  const r = f(...n);
  return Number.isFinite(r) ? r : new CellError('#NUM!');
};

const text = (f: (s: string, ...n: number[]) => Value) => (args: Arg[]) => {
  const [first, ...rest] = args;
  if (Array.isArray(first)) return new CellError('#VALUE!');
  const s = toText(first ?? null);
  if (isErr(s)) return s;
  const n: number[] = [];
  for (const a of rest) {
    if (Array.isArray(a)) return new CellError('#VALUE!');
    const v = toNumber(a);
    if (isErr(v)) return v;
    n.push(v);
  }
  return f(s, ...n);
};

const roundTo = (x: number, d: number, mode: 'round' | 'up' | 'down') => {
  const f = 10 ** Math.trunc(d);
  // To 15 significant digits first, so 1.005 rounds the way it's written rather than the way it's
  // stored (100.49999…), while a value really off a whole number keeps its side of it.
  const y = Number((Math.abs(x) * f).toPrecision(15));
  const r = mode === 'round' ? Math.round(y) : mode === 'up' ? Math.ceil(y) : Math.floor(y);
  return (Math.sign(x) * r) / f;
};

// ---- Dates (serial numbers of days; see dates.ts) and lookups ----

/** A date argument as a whole serial: a number, or text that reads as one (`2027-01-31`). */
function dateArg(a: Arg | undefined): number | CellError {
  if (Array.isArray(a)) return new CellError('#VALUE!');
  const n = toNumber(a ?? null);
  if (isErr(n)) return n;
  return n < 0 || n >= MAX_SERIAL + 1 ? new CellError('#NUM!') : Math.floor(n);
}

/** A whole-number argument (Excel drops the fraction). */
function intArg(a: Arg | undefined, fallback?: number): number | CellError {
  // Left out, or left empty between commas.
  if ((a === undefined || a === null) && fallback !== undefined) return fallback;
  if (Array.isArray(a)) return new CellError('#VALUE!');
  const n = toNumber(a ?? null);
  return isErr(n) ? n : Math.trunc(n);
}

const dateFn =
  (f: (...n: number[]) => Value, kinds: ('date' | 'int')[]) =>
  (args: Arg[]): Value => {
    const n: number[] = [];
    for (let i = 0; i < args.length; i++) {
      const v = kinds[i] === 'date' ? dateArg(args[i]) : intArg(args[i]);
      if (isErr(v)) return v;
      n.push(v);
    }
    return f(...n);
  };

const orNum = (v: number | null): Value => (v === null ? new CellError('#NUM!') : v);

/** A serial's date, known to be one (dateArg checked it). */
const dateParts = (s: number) => partsOf(s)!;

function edate(start: number, months: number): Value {
  const p = dateParts(start);
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  if (y < 1900 || y > 9999) return new CellError('#NUM!');
  return orNum(serialOf(y, m, Math.min(p.d, daysInMonth(y, m))));
}

function eomonth(start: number, months: number): Value {
  const p = dateParts(start);
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  if (y < 1900 || y > 9999) return new CellError('#NUM!');
  return orNum(serialOf(y, m, daysInMonth(y, m)));
}

/** DATEDIF(start, end, unit): whole years, months or days between two dates, as Excel counts them. */
function datedif(args: Arg[]): Value {
  const s = dateArg(args[0]);
  const e = dateArg(args[1]);
  if (isErr(s)) return s;
  if (isErr(e)) return e;
  if (Array.isArray(args[2])) return new CellError('#VALUE!');
  const unit = toText(args[2] ?? null);
  if (isErr(unit)) return unit;
  if (s > e) return new CellError('#NUM!');
  const a = dateParts(s);
  const b = dateParts(e);
  const months = (b.y - a.y) * 12 + (b.m - a.m) - (b.d < a.d ? 1 : 0);
  switch (unit.toUpperCase()) {
    case 'D':
      return e - s;
    case 'M':
      return months;
    case 'Y':
      return Math.floor(months / 12);
    case 'YM':
      return months % 12;
    case 'MD': {
      if (b.d >= a.d) return b.d - a.d;
      // Days from the start's day in the month before the end's.
      const py = b.m === 1 ? b.y - 1 : b.y;
      const pm = b.m === 1 ? 12 : b.m - 1;
      return Math.max(0, daysInMonth(py, pm) - a.d) + b.d;
    }
    case 'YD': {
      // The start moved to the latest year that keeps it on or before the end.
      const at = (y: number) => serialOf(y, a.m, Math.min(a.d, daysInMonth(y, a.m)))!;
      let from = at(b.y);
      if (from > e) from = at(b.y - 1);
      return e - from;
    }
    default:
      return new CellError('#NUM!');
  }
}

/** The holidays given to NETWORKDAYS or WORKDAY, as whole serials. */
function holidays(a: Arg | undefined): Set<number> | CellError {
  const out = new Set<number>();
  for (const v of a === undefined ? [] : Array.isArray(a) ? a : [a]) {
    if (v === null || v === '') continue;
    const d = dateArg(v);
    if (isErr(d)) return d;
    out.add(d);
  }
  return out;
}

const isWeekday = (s: number) => weekdayOf(s) < 5;

/** Monday to Friday from the start of time up to and including `s`. */
function weekdaysThrough(s: number): number {
  // Serial 0 was a Saturday by Excel's count; count from the Monday after it.
  const d = s - 2;
  if (d < 0) return 0;
  return Math.floor(d / 7) * 5 + Math.min((d % 7) + 1, 5);
}

/** NETWORKDAYS(start, end, [holidays]): weekdays from one date to another, both counted, holidays not. */
function networkdays(args: Arg[]): Value {
  const s = dateArg(args[0]);
  const e = dateArg(args[1]);
  if (isErr(s)) return s;
  if (isErr(e)) return e;
  const hol = holidays(args[2]);
  if (isErr(hol)) return hol;
  const [lo, hi] = s <= e ? [s, e] : [e, s];
  let n = weekdaysThrough(hi) - weekdaysThrough(lo - 1);
  for (const h of hol) if (h >= lo && h <= hi && isWeekday(h)) n--;
  return s <= e ? n : -n;
}

/** WORKDAY(start, days, [holidays]): the date that many weekdays on (or back), holidays skipped. */
function workday(args: Arg[]): Value {
  const s = dateArg(args[0]);
  const n = intArg(args[1]);
  if (isErr(s)) return s;
  if (isErr(n)) return n;
  const hol = holidays(args[2]);
  if (isErr(hol)) return hol;
  if (Math.abs(n) > MAX_SERIAL) return new CellError('#NUM!');
  const step = n < 0 ? -1 : 1;
  // Whole weeks first, then day by day (holidays are checked one day at a time).
  let d = s;
  let left = Math.abs(n);
  if (hol.size === 0 && left > 10) {
    const weeks = Math.floor((left - 5) / 5);
    d += step * weeks * 7;
    left -= weeks * 5;
  }
  while (left > 0) {
    d += step;
    if (d < 0 || d > MAX_SERIAL) return new CellError('#NUM!');
    if (isWeekday(d) && !hol.has(d)) left--;
  }
  return d;
}

/** A range's values and its shape; a lone value is a one-cell range. */
function shaped(a: Arg | undefined): { vs: Value[]; width: number; rows: number } {
  const vs = a === undefined ? [] : Array.isArray(a) ? a : [a];
  const width = (Array.isArray(a) && (a as Value[] & { width?: number }).width) || 1;
  return { vs, width, rows: Math.ceil(vs.length / width) };
}

/** What a lookup compares: text case-blind, with `*`, `?` and `~` as wildcards when asked for. */
function matcher(needle: Value, wildcard: boolean, blank = false): (v: Value) => boolean {
  if (blank && needle === null) return (v) => v === null || v === '';
  if (wildcard && typeof needle === 'string' && /[*?~]/.test(needle)) {
    const pattern = globPattern(needle);
    return (v) => typeof v === 'string' && globMatch(pattern, v.toLowerCase());
  }
  return (v) => v !== null && (typeof v === 'number') === (typeof needle === 'number') && !isErr(v) && compare(v, needle) === 0;
}

const sameKind = (a: Value, b: Value) =>
  (typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string') || (typeof a === 'boolean' && typeof b === 'boolean');

/**
 * Where `needle` is in a list, by XLOOKUP's rules: mode 0 exact, -1 exact or the next smaller,
 * 1 exact or the next larger, 2 with wildcards; searched first to last, or last to first with a
 * negative `search`. -1 when it isn't there.
 */
function lookupIndex(list: Value[], needle: Value, mode: number, search: number, blank = false): number {
  const order = search < 0 ? list.map((_, i) => list.length - 1 - i) : list.map((_, i) => i);
  const exact = matcher(needle, mode === 2, blank);
  let best = -1;
  for (const i of order) {
    const v = list[i]!;
    if (exact(v)) return i;
    if ((mode === -1 || mode === 1) && sameKind(v, needle)) {
      const d = compare(v, needle);
      if ((mode === -1 && d < 0 && (best < 0 || compare(v, list[best]!) > 0)) || (mode === 1 && d > 0 && (best < 0 || compare(v, list[best]!) < 0))) best = i;
    }
  }
  return best;
}

/** XLOOKUP(value, look in, return from, [if not found], [match mode], [search mode]). */
function xlookup(args: Arg[]): Value {
  const [needle, lookIn, returnFrom, notFound] = args;
  if (Array.isArray(needle)) return new CellError('#VALUE!');
  if (isErr(needle)) return needle;
  const mode = intArg(args[4], 0);
  const search = intArg(args[5], 1);
  if (isErr(mode)) return mode;
  if (isErr(search)) return search;
  if (![0, -1, 1, 2].includes(mode) || ![1, -1, 2, -2].includes(search)) return new CellError('#VALUE!');
  // A range that is itself an error (#REF!) is that error, not a list it isn't found in.
  if (isErr(lookIn)) return lookIn;
  if (isErr(returnFrom)) return returnFrom;
  const look = shaped(lookIn);
  const ret = shaped(returnFrom);
  // The list searched is one row or one column; what comes back is the same cell of the other.
  if (look.width !== 1 && look.rows !== 1) return new CellError('#VALUE!');
  if (ret.vs.length !== look.vs.length || (look.width === 1 ? ret.width !== 1 : ret.rows !== 1)) return new CellError('#VALUE!');
  // Left out, the value looked for is an empty cell, as in Excel.
  const i = lookupIndex(look.vs, needle ?? null, mode, search, args[0] === null);
  if (i < 0) return notFound === undefined || notFound === null ? new CellError('#N/A') : Array.isArray(notFound) ? new CellError('#VALUE!') : notFound;
  return ret.vs[i] ?? null;
}

/** MATCH(value, list, [type]): the position of a value in one row or column. */
function match(args: Arg[]): Value {
  const [needle, list] = args;
  if (Array.isArray(needle)) return new CellError('#VALUE!');
  if (isErr(needle)) return needle;
  const type = intArg(args[2], 1);
  if (isErr(type)) return type;
  if (isErr(list)) return list;
  const l = shaped(list);
  if (l.width !== 1 && l.rows !== 1) return new CellError('#N/A');
  let hit = -1;
  if (type === 0) hit = lookupIndex(l.vs, needle ?? null, 2, 1);
  else {
    // A sorted list, ascending for 1 (the last not above the value) or descending for -1 (the last not below).
    for (let i = 0; i < l.vs.length; i++) {
      const v = l.vs[i]!;
      if (v === null || isErr(v) || !sameKind(v, needle ?? null)) continue;
      const d = compare(v, needle ?? null) * (type > 0 ? 1 : -1);
      if (d > 0) break;
      hit = i;
      if (d === 0 && type > 0) continue;
    }
  }
  return hit < 0 ? new CellError('#N/A') : hit + 1;
}

/** INDEX(range, row, [column]): one cell of a range, counted from 1. */
function index(args: Arg[]): Value {
  const t = shaped(args[0]);
  const r = intArg(args[1]);
  const c = intArg(args[2], 1);
  if (isErr(r)) return r;
  if (isErr(c)) return c;
  // A single row given only a number is read along the row.
  const [row, col] = t.rows === 1 && (args[2] === undefined || args[2] === null) ? [1, r] : [r, c];
  if (row < 1 || col < 1) return new CellError(row < 0 || col < 0 ? '#VALUE!' : '#REF!');
  if (row > t.rows || col > t.width) return new CellError('#REF!');
  return t.vs[(row - 1) * t.width + col - 1] ?? null;
}

const FUNCTIONS: Record<string, { min: number; max: number; fn: (args: Arg[]) => Value }> = {
  SUM: { min: 1, max: 255, fn: (a) => mapNums(a, (n) => n.reduce((x, y) => x + y, 0)) },
  PRODUCT: { min: 1, max: 255, fn: (a) => mapNums(a, (n) => n.reduce((x, y) => x * y, 1)) },
  AVERAGE: { min: 1, max: 255, fn: (a) => mapNums(a, (n) => (n.length ? n.reduce((x, y) => x + y, 0) / n.length : new CellError('#DIV/0!'))) },
  MIN: { min: 1, max: 255, fn: (a) => mapNums(a, (n) => (n.length ? Math.min(...n) : 0)) },
  MAX: { min: 1, max: 255, fn: (a) => mapNums(a, (n) => (n.length ? Math.max(...n) : 0)) },
  MEDIAN: {
    min: 1,
    max: 255,
    fn: (a) =>
      mapNums(a, (n) => {
        if (!n.length) return new CellError('#NUM!');
        const s = [...n].sort((x, y) => x - y);
        const m = s.length >> 1;
        return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
      }),
  },
  COUNT: { min: 1, max: 255, fn: (a) => flat(a).filter((v) => typeof v === 'number').length },
  COUNTA: { min: 1, max: 255, fn: (a) => flat(a).filter((v) => v !== null && v !== '').length },
  COUNTBLANK: { min: 1, max: 1, fn: (a) => flat(a).filter((v) => v === null || v === '').length },
  ROUND: { min: 1, max: 2, fn: num((x, d = 0) => roundTo(x, d, 'round')) },
  ROUNDUP: { min: 1, max: 2, fn: num((x, d = 0) => roundTo(x, d, 'up')) },
  ROUNDDOWN: { min: 1, max: 2, fn: num((x, d = 0) => roundTo(x, d, 'down')) },
  INT: { min: 1, max: 1, fn: num(Math.floor) },
  ABS: { min: 1, max: 1, fn: num(Math.abs) },
  SQRT: { min: 1, max: 1, fn: num((x) => (x < 0 ? NaN : Math.sqrt(x))) },
  POWER: { min: 2, max: 2, fn: num((x, y) => x ** y) },
  MOD: { min: 2, max: 2, fn: (a) => (toNumber(a[1] as Value) === 0 ? new CellError('#DIV/0!') : num((x, y) => x - y * Math.floor(x / y))(a)) },
  PI: { min: 0, max: 0, fn: () => Math.PI },
  IF: {
    min: 2,
    max: 3,
    fn: (a) => {
      if (Array.isArray(a[0])) return new CellError('#VALUE!');
      const c = toBool(a[0]!);
      if (isErr(c)) return c;
      const v = c ? a[1] : a.length > 2 ? a[2] : false;
      return Array.isArray(v) ? new CellError('#VALUE!') : (v ?? 0);
    },
  },
  AND: { min: 1, max: 255, fn: (a) => logic(a, (b) => b.every(Boolean)) },
  OR: { min: 1, max: 255, fn: (a) => logic(a, (b) => b.some(Boolean)) },
  NOT: {
    min: 1,
    max: 1,
    fn: (a) => {
      if (Array.isArray(a[0])) return new CellError('#VALUE!');
      const b = toBool(a[0] ?? null);
      return isErr(b) ? b : !b;
    },
  },
  CONCAT: { min: 1, max: 255, fn: (a) => concat(flat(a)) },
  CONCATENATE: { min: 1, max: 255, fn: (a) => concat(flat(a)) },
  LEN: { min: 1, max: 1, fn: text((s) => [...s].length) },
  UPPER: { min: 1, max: 1, fn: text((s) => s.toUpperCase()) },
  LOWER: { min: 1, max: 1, fn: text((s) => s.toLowerCase()) },
  TRIM: { min: 1, max: 1, fn: text((s) => s.trim().replace(/ {2,}/g, ' ')) },
  LEFT: { min: 1, max: 2, fn: text((s, n = 1) => (n < 0 ? new CellError('#VALUE!') : [...s].slice(0, n).join(''))) },
  RIGHT: { min: 1, max: 2, fn: text((s, n = 1) => (n < 0 ? new CellError('#VALUE!') : n === 0 ? '' : [...s].slice(-n).join(''))) },
  MID: { min: 3, max: 3, fn: text((s, start, n) => (start! < 1 || n! < 0 ? new CellError('#VALUE!') : [...s].slice(start! - 1, start! - 1 + n!).join(''))) },
  SUMIF: { min: 2, max: 3, fn: (a) => ifAggregate(a, 'sum') },
  COUNTIF: { min: 2, max: 2, fn: (a) => ifAggregate(a, 'count') },
  AVERAGEIF: { min: 2, max: 3, fn: (a) => ifAggregate(a, 'average') },
  TODAY: { min: 0, max: 0, fn: () => nowSerial(false) },
  NOW: { min: 0, max: 0, fn: () => nowSerial(true) },
  DATE: { min: 3, max: 3, fn: dateFn((y, m, d) => orNum(serialOf(y!, m!, d!)), ['int', 'int', 'int']) },
  TIME: {
    min: 3,
    max: 3,
    fn: dateFn((h, m, s) => {
      const secs = h! * 3600 + m! * 60 + s!;
      return !Number.isFinite(secs) || secs < 0 ? new CellError('#NUM!') : (secs % 86_400) / 86_400;
    }, ['int', 'int', 'int']),
  },
  DATEVALUE: {
    min: 1,
    max: 1,
    fn: (a) => {
      if (typeof a[0] !== 'string') return new CellError('#VALUE!');
      const d = dateFromText(a[0]);
      return d ? Math.floor(d.serial) : new CellError('#VALUE!');
    },
  },
  YEAR: { min: 1, max: 1, fn: dateFn((s) => dateParts(s!).y, ['date']) },
  MONTH: { min: 1, max: 1, fn: dateFn((s) => dateParts(s!).m, ['date']) },
  DAY: { min: 1, max: 1, fn: dateFn((s) => dateParts(s!).d, ['date']) },
  WEEKDAY: {
    min: 1,
    max: 2,
    fn: (a) =>
      dateFn(
        (s, type = 1) => {
          const w = weekdayOf(s!);
          return type === 1 ? ((w + 1) % 7) + 1 : type === 2 ? w + 1 : type === 3 ? w : new CellError('#NUM!');
        },
        ['date', 'int'],
      )(a),
  },
  DAYS: { min: 2, max: 2, fn: dateFn((e, s) => e! - s!, ['date', 'date']) },
  EDATE: { min: 2, max: 2, fn: dateFn((s, m) => edate(s!, m!), ['date', 'int']) },
  EOMONTH: { min: 2, max: 2, fn: dateFn((s, m) => eomonth(s!, m!), ['date', 'int']) },
  DATEDIF: { min: 3, max: 3, fn: datedif },
  NETWORKDAYS: { min: 2, max: 3, fn: networkdays },
  WORKDAY: { min: 2, max: 3, fn: workday },
  XLOOKUP: { min: 3, max: 6, fn: xlookup },
  MATCH: { min: 2, max: 3, fn: match },
  INDEX: { min: 2, max: 3, fn: index },
};

/** Arguments where a lone cell reference is taken as a range, as Excel's aggregates take it. */
const AS_RANGE: Record<string, 'all' | number[]> = {
  SUM: 'all',
  PRODUCT: 'all',
  AVERAGE: 'all',
  MIN: 'all',
  MAX: 'all',
  MEDIAN: 'all',
  AND: 'all',
  OR: 'all',
  SUMIF: [0, 2],
  COUNTIF: [0],
  AVERAGEIF: [0, 2],
  NETWORKDAYS: [2],
  WORKDAY: [2],
  XLOOKUP: [1, 2],
  MATCH: [1],
  INDEX: [0],
};

function mapNums(a: Arg[], f: (n: number[]) => Value): Value {
  const n = numbers(a);
  return isErr(n) ? n : f(n);
}

/** AND and OR: in ranges, only numbers and booleans count; given directly, text must read as TRUE or FALSE. */
function logic(a: Arg[], f: (b: boolean[]) => boolean): Value {
  const out: boolean[] = [];
  for (const x of a) {
    if (Array.isArray(x)) {
      for (const v of x) {
        if (isErr(v)) return v;
        if (typeof v === 'number' || typeof v === 'boolean') out.push(Boolean(v));
      }
    } else if (x !== null) {
      const b = toBool(x);
      if (isErr(b)) return b;
      out.push(b);
    }
  }
  return out.length ? f(out) : new CellError('#VALUE!');
}

function concat(values: Value[]): Value {
  let s = '';
  for (const v of values) {
    const t = toText(v);
    if (isErr(t)) return t;
    s += t;
  }
  return s;
}

function ifAggregate(a: Arg[], kind: 'sum' | 'count' | 'average'): Value {
  const [range, crit, sumRange] = a;
  if (!Array.isArray(range) || Array.isArray(crit)) return new CellError('#VALUE!');
  const test = criterion(crit ?? null);
  const values = Array.isArray(sumRange) ? sumRange : range;
  let total = 0;
  let matched = 0;
  let counted = 0;
  for (let i = 0; i < range.length; i++) {
    if (!test(range[i]!)) continue;
    matched++;
    if (kind === 'count') continue;
    const x = values[i] ?? null;
    // An error among the values picked shows, as in Excel; text and empty cells are skipped.
    if (isErr(x)) return x;
    if (typeof x === 'number') {
      total += x;
      counted++;
    }
  }
  if (kind === 'count') return matched;
  if (kind === 'sum') return total;
  return counted ? total / counted : new CellError('#DIV/0!');
}

/** A sheet as formulas see it: its name, for other sheets to read it by, and its cells. */
export interface NamedGrid {
  name: string;
  grid: Grid;
}

/**
 * Work out every cell. Formulas are parsed once and evaluated on demand, each cell at most once;
 * a formula that depends on itself, directly or not, shows #CYCLE!.
 */
export function evaluateGrid(grid: Grid): Value[][] {
  return evaluateSheets([{ name: '', grid }], [0])[0]!;
}

/** Every sheet's cells worked out, with formulas that read other sheets by name (Costs!B2). */
export function evaluateBook(pages: readonly NamedGrid[]): Value[][][] {
  return evaluateSheets(
    pages,
    pages.map((_, i) => i),
  );
}

/** One sheet's cells worked out; the other sheets are read only where its formulas reach them. */
export function evaluateSheet(pages: readonly NamedGrid[], index: number): Value[][] {
  return evaluateSheets(pages, [index])[index] ?? [];
}

/**
 * Only the given cells of one sheet worked out, with what they read: cheaper than the whole
 * sheet when a few cells are wanted (a preview), as nothing else is evaluated.
 */
export function evaluateCells(pages: readonly NamedGrid[], index: number, cells: readonly { c: number; r: number }[]): Value[] {
  const out = evaluateSheets(pages, [], cells.map(({ c, r }) => ({ s: index, c, r })));
  return cells.map(({ c, r }) => out[index]?.[r]?.[c] ?? null);
}

/** Thrown when a formula reads formula cells that aren't worked out yet, naming them. */
class Need {
  constructor(readonly at: CellAt[]) {}
}

type CellAt = { s: number; c: number; r: number };

/**
 * The cells of the sheets in `targets`, and any `cells` named, worked out; other cells only as
 * far as they're read.
 */
function evaluateSheets(pages: readonly NamedGrid[], targets: number[], cells: readonly CellAt[] = []): Value[][][] {
  return evaluatePass(pages, targets, cells, new Set<number>());
}

function evaluatePass(pages: readonly NamedGrid[], targets: number[], cells: readonly CellAt[], cyclic: Set<number>): Value[][][] {
  // The widest row sets a sheet's width: rows from a backup or a file may be uneven.
  const shape = pages.map(({ grid }) => ({ rows: grid.length, cols: grid.reduce((w, row) => Math.max(w, row.length), 0) }));
  /** Where each sheet's cells start among the keys that name a cell in any sheet. */
  const offset: number[] = [];
  let total = 0;
  for (const { rows, cols } of shape) {
    offset.push(total);
    total += rows * cols;
  }
  /** Sheets by name, capitals aside; the first of a name wins. */
  const byName = new Map<string, number>();
  pages.forEach(({ name }, i) => {
    const k = name.toLocaleLowerCase();
    if (!byName.has(k)) byName.set(k, i);
  });
  const out: (Value | undefined)[][][] = pages.map(({ grid }) => grid.map((r) => Array<Value | undefined>(r.length).fill(undefined)));
  const keyOf = (s: number, c: number, r: number) => offset[s]! + r * shape[s]!.cols + c;
  /** Each formula parsed once a pass; null where it doesn't parse. */
  const trees = new Map<number, Node | null>();
  const tree = (key: number, raw: string): Node | null => {
    let t = trees.get(key);
    if (t === undefined) {
      try {
        t = parseFormula(raw.slice(1));
      } catch {
        t = null;
      }
      trees.set(key, t);
    }
    return t;
  };
  const isFormula = (raw: string | undefined) => raw !== undefined && raw.startsWith('=') && raw.length > 1;
  /** What a formula stopped by `Need` had worked out so far, kept for when it's tried again. */
  const partial = new Map<number, Map<Node, Arg>>();
  let scratch = new Map<Node, Arg>();
  /**
   * A cell as a formula reads it. A formula cell that isn't worked out yet isn't worked out
   * here, inside another formula: `Need` stops the reader instead, and the cell is worked out
   * first by the loop in `want`. So evaluation never recurses from one cell into another.
   */
  const read = (s: number, c: number, r: number): Value => {
    const { rows, cols } = shape[s]!;
    if (r < 0 || c < 0 || r >= rows || c >= cols) return null;
    const done = out[s]![r]![c];
    if (done !== undefined) return done;
    if (cyclic.has(keyOf(s, c, r))) return (out[s]![r]![c] = new CellError('#CYCLE!'));
    const raw = pages[s]!.grid[r]![c];
    if (!isFormula(raw)) return (out[s]![r]![c] = literal(raw ?? ''));
    throw new Need([{ s, c, r }]);
  };
  /** Work out one cell, as far as what it reads is ready: `Need` names what isn't. */
  const compute = (s: number, c: number, r: number): void => {
    const { rows, cols } = shape[s]!;
    if (r < 0 || c < 0 || r >= rows || c >= cols || out[s]![r]![c] !== undefined) return;
    const key = keyOf(s, c, r);
    const raw = pages[s]!.grid[r]![c];
    if (cyclic.has(key) || !isFormula(raw)) {
      read(s, c, r);
      return;
    }
    // A fresh one is only needed when the last was kept for a formula stopped partway.
    let memo = partial.get(key);
    if (!memo) {
      memo = scratch;
      memo.clear();
    }
    let v: Value;
    try {
      const t = tree(key, raw!);
      if (t === null) throw new CellError('#ERROR!');
      v = evaluate(t, reader[s]!, memo);
    } catch (e) {
      if (e instanceof Need) {
        partial.set(key, memo);
        if (memo === scratch) scratch = new Map();
        throw e;
      }
      // A formula too long or too deep to work out is an error in its own cell.
      v = e instanceof CellError ? e : new CellError('#ERROR!');
    }
    partial.delete(key);
    out[s]![r]![c] = v;
  };
  /** How a formula on each sheet reads a cell: on its own sheet, or on the one it names. */
  const reader = pages.map((_, s) => (c: number, r: number, name?: string): Value => {
    if (name === undefined) return read(s, c, r);
    const t = byName.get(name.toLocaleLowerCase());
    return t === undefined ? new CellError('#REF!') : read(t, c, r);
  });
  /** Each sheet's formula cells, as a list and as a mark per cell, found the first time a range on it needs them. */
  const formulasOn: ({ list: CellAt[]; marks: Uint8Array } | undefined)[] = [];
  const formulaCells = (s: number) => {
    let found = formulasOn[s];
    if (!found) {
      const { rows, cols } = shape[s]!;
      found = { list: [], marks: new Uint8Array(rows * cols) };
      const { list, marks } = found;
      pages[s]!.grid.forEach((row, r) =>
        row.forEach((raw, c) => {
          if (!isFormula(raw)) return;
          list.push({ s, c, r });
          marks[r * cols + c] = 1;
        }),
      );
      formulasOn[s] = found;
    }
    return found;
  };
  /**
   * A block of cells a formula can read (one cell, or a range), kept as its bounds rather than a
   * list of cells, however big; `sure` unless only an IF branch or IFERROR's fallback reads it.
   * `byList` when the block is bigger than its sheet's formulas, so it's looked through by those.
   */
  type Read = { s: number; c1: number; r1: number; c2: number; r2: number; byList: boolean; sure: boolean };
  /** Where the next formula cell of a block is, from cursor `j` on; -1 when there's none. */
  const seek = (rd: Read, j: number): number => {
    const { list, marks } = formulaCells(rd.s);
    if (rd.byList) {
      for (; j < list.length; j++) {
        const f = list[j]!;
        if (f.r >= rd.r1 && f.r <= rd.r2 && f.c >= rd.c1 && f.c <= rd.c2) return j;
      }
      return -1;
    }
    const w = rd.c2 - rd.c1 + 1;
    const n = w * (rd.r2 - rd.r1 + 1);
    const cols = shape[rd.s]!.cols;
    for (; j < n; j++) if (marks[(rd.r1 + Math.floor(j / w)) * cols + rd.c1 + (j % w)]) return j;
    return -1;
  };
  /** The cell at a cursor `seek` gave. */
  const cellAt = (rd: Read, j: number): CellAt => {
    if (rd.byList) return formulaCells(rd.s).list[j]!;
    const w = rd.c2 - rd.c1 + 1;
    return { s: rd.s, c: rd.c1 + (j % w), r: rd.r1 + Math.floor(j / w) };
  };
  /**
   * What a formula can read, whichever way its IFs go: the cells it names, and its ranges.
   * The formula is walked with a stack of its own, so a formula of any length is fine here.
   */
  const reads = (at: CellAt): Read[] => {
    const raw = pages[at.s]!.grid[at.r]![at.c];
    const t = isFormula(raw) ? tree(keyOf(at.s, at.c, at.r), raw!) : null;
    const found: Read[] = [];
    if (!t) return found;
    const sheet = (name: string | undefined) => (name === undefined ? at.s : byName.get(name.toLocaleLowerCase()));
    const todo: { n: Node; sure: boolean }[] = [{ n: t, sure: true }];
    while (todo.length) {
      const { n, sure } = todo.pop()!;
      if (n.t === 'ref') {
        const s = sheet(n.s);
        if (s !== undefined && n.r < shape[s]!.rows && n.c < shape[s]!.cols && isFormula(pages[s]!.grid[n.r]?.[n.c]))
          found.push({ s, c1: n.c, r1: n.r, c2: n.c, r2: n.r, byList: false, sure });
      } else if (n.t === 'range') {
        const s = sheet(n.s);
        if (s === undefined) continue;
        const r2 = Math.min(n.r2, shape[s]!.rows - 1);
        const c2 = Math.min(n.c2, shape[s]!.cols - 1);
        if (r2 < n.r1 || c2 < n.c1) continue;
        const byList = (r2 - n.r1 + 1) * (c2 - n.c1 + 1) > formulaCells(s).list.length;
        found.push({ s, c1: n.c1, r1: n.r1, c2, r2, byList, sure });
      } else if (n.t === 'neg' || n.t === 'pct') todo.push({ n: n.x, sure });
      else if (n.t === 'bin') todo.push({ n: n.a, sure }, { n: n.b, sure });
      else if (n.t === 'call') {
        // Only the branch taken is worked out (see `evaluate`): IF's branches, and IFERROR's fallback.
        // A call `evaluate` turns down (an unknown name, or the wrong number of arguments) reads none.
        const maybe = rejected(n) ? 0 : n.name === 'IF' && n.args.length >= 2 ? 1 : n.name === 'IFERROR' ? 1 : Infinity;
        n.args.forEach((a, i) => todo.push({ n: a, sure: sure && i < maybe }));
      }
    }
    return found;
  };
  const readsOf = (at: CellAt, key: number): Read[] => {
    let next = edges.get(key);
    if (!next) edges.set(key, (next = reads(at)));
    return next;
  };
  /** What each formula found so far can read. */
  const edges = new Map<number, Read[]>();
  /** Where each formula came in the search below, and the earliest it can reach back to. */
  const order = new Map<number, number>();
  const low = new Map<number, number>();
  /** Formulas whose group isn't settled yet, in the order they were reached. */
  const open: number[] = [];
  const opened = new Set<number>();
  /**
   * Find the cycles among everything a formula can read, without recursion however long the
   * chain: a depth-first search with its own stack (Tarjan's) gives each group of formulas that
   * read one another round in a ring. A group of more than one, or a formula that reads itself,
   * is a cycle: all of it reads #CYCLE!, whichever way its IFs go, as in Excel.
   */
  const discover = (start: CellAt, k0: number) => {
    if (order.has(k0)) return;
    const frames: { key: number; next: Read[]; i: number; j: number; self: boolean }[] = [];
    const enter = (at: CellAt, key: number) => {
      order.set(key, order.size);
      low.set(key, order.get(key)!);
      open.push(key);
      opened.add(key);
      frames.push({ key, next: readsOf(at, key), i: 0, j: 0, self: false });
    };
    enter(start, k0);
    while (frames.length) {
      const f = frames[frames.length - 1]!;
      if (f.i < f.next.length) {
        const rd = f.next[f.i]!;
        const j = seek(rd, f.j);
        if (j < 0) {
          f.i++;
          f.j = 0;
          continue;
        }
        f.j = j + 1;
        const at = cellAt(rd, j);
        const k = keyOf(at.s, at.c, at.r);
        if (k === f.key) f.self = true;
        if (!order.has(k)) enter(at, k);
        else if (opened.has(k)) low.set(f.key, Math.min(low.get(f.key)!, order.get(k)!));
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.key, Math.min(low.get(parent.key)!, low.get(f.key)!));
      if (low.get(f.key) !== order.get(f.key)) continue;
      // f is the first of its group: the group is everything opened since.
      const group = open.splice(open.lastIndexOf(f.key));
      for (const k of group) opened.delete(k);
      if (group.length > 1 || f.self) for (const k of group) cyclic.add(k);
    }
  };
  const done = ({ s, c, r }: CellAt) => out[s]![r]![c] !== undefined;
  /** Whether every formula cell a formula can read is worked out already. */
  const allDone = (next: Read[]) => {
    for (const rd of next) {
      const vals = out[rd.s]!;
      if (rd.byList) {
        for (let j = seek(rd, 0); j >= 0; j = seek(rd, j + 1)) {
          const f = formulaCells(rd.s).list[j]!;
          if (vals[f.r]![f.c] === undefined) return false;
        }
        continue;
      }
      // Cell by cell, without making an object for each: a range can hold thousands of formulas.
      const { marks } = formulaCells(rd.s);
      const cols = shape[rd.s]!.cols;
      for (let r = rd.r1; r <= rd.r2; r++) {
        const row = vals[r]!;
        for (let c = rd.c1; c <= rd.c2; c++) if (marks[r * cols + c] && row[c] === undefined) return false;
      }
    }
    return true;
  };
  /**
   * Work out one cell, and what it needs first, with a stack of its own rather than recursion,
   * however deep. A formula is worked out after what it's sure to read (a depth-first search);
   * what only an untaken branch reads is never worked out. Where a formula reads a cell that
   * isn't ready (one a branch taken reads, or a range of them), it stays on the stack, stopped,
   * with the cells it needs above it; once they're done it's tried again, keeping the parts it
   * had finished (a big SUM, say), and the search goes on from where it was. Cycles are all
   * marked before anything in them is worked out, so this always comes to an end.
   */
  const want = (start: CellAt) => {
    if (done(start)) return;
    /** A cell on the stack: walking what it's sure to read, or stopped, with the cells it needs to go through. */
    type Frame = { at: CellAt; key: number; next: Read[]; i: number; j: number; need: CellAt[] | null; n: number };
    const frames: Frame[] = [];
    /**
     * Cells on the stack, walking or stopped: the path from `start`, nothing merely queued
     * (the cells a stopped formula needs are pushed one at a time), so reaching one again is a cycle.
     */
    const onStack = new Set<number>();
    const push = (at: CellAt) => {
      const key = keyOf(at.s, at.c, at.r);
      if (done(at)) return;
      if (!isFormula(pages[at.s]!.grid[at.r]?.[at.c]) || cyclic.has(key)) {
        compute(at.s, at.c, at.r);
        return;
      }
      if (!order.has(key)) {
        // Everything it reads ready already (row order, mostly): nothing to search, and no cycle
        // can run through it, as each of those was searched when it was worked out.
        if (allDone(readsOf(at, key))) {
          compute(at.s, at.c, at.r);
          return;
        }
        discover(at, key);
        if (cyclic.has(key)) {
          compute(at.s, at.c, at.r);
          return;
        }
      }
      onStack.add(key);
      frames.push({ at, key, next: readsOf(at, key), i: 0, j: 0, need: null, n: 0 });
    };
    push(start);
    while (frames.length) {
      const f = frames[frames.length - 1]!;
      if (f.need) {
        if (f.n < f.need.length) {
          const at = f.need[f.n++]!;
          const k = keyOf(at.s, at.c, at.r);
          // Can't happen with every cycle marked; but if it did, it's a cycle, not a hang.
          if (onStack.has(k)) cyclic.add(k);
          else push(at);
          continue;
        }
      } else if (f.i < f.next.length) {
        const rd = f.next[f.i]!;
        const j = rd.sure ? seek(rd, f.j) : -1;
        if (j < 0) {
          f.i++;
          f.j = 0;
          continue;
        }
        f.j = j + 1;
        const at = cellAt(rd, j);
        if (!onStack.has(keyOf(at.s, at.c, at.r))) push(at);
        continue;
      }
      try {
        compute(f.at.s, f.at.c, f.at.r);
        frames.pop();
        onStack.delete(f.key);
      } catch (e) {
        if (!(e instanceof Need)) throw e;
        f.need = e.at;
        f.n = 0;
      }
    }
  };
  for (const s of targets) {
    const { rows, cols } = shape[s]!;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (out[s]![r]?.[c] === undefined) want({ s, c, r });
  }
  for (const at of cells) if (pages[at.s] && at.r >= 0 && at.c >= 0 && at.r < shape[at.s]!.rows && at.c < shape[at.s]!.cols) want(at);
  return out as Value[][][];
}

/** Whether `evaluate` turns a call down before reading any of its arguments. */
function rejected(n: Extract<Node, { t: 'call' }>): boolean {
  if (n.name.startsWith('#NAME:')) return true;
  if (n.name === 'IFERROR') return n.args.length !== 2;
  if ((n.name === 'IF' && n.args.length >= 2) || n.name === 'VLOOKUP') return false;
  const f = FUNCTIONS[n.name];
  return !f || n.args.length < f.min || n.args.length > f.max;
}

/** A cell's value from the formula's point of view, read through `cell`. */
function evaluate(node: Node, cell: (c: number, r: number, sheet?: string) => Value, memo?: Map<Node, Arg>): Value {
  /** Each part worked out once: kept in `memo`, a formula tried again picks up where it was. */
  const ev = (n: Node): Arg => {
    if (!memo || (n.t !== 'range' && n.t !== 'call')) return run(n);
    if (memo.has(n)) return memo.get(n)!;
    const v = run(n);
    memo.set(n, v);
    return v;
  };
  const run = (n: Node): Arg => {
    switch (n.t) {
      case 'num':
      case 'str':
      case 'bool':
        return n.v;
      case 'err':
        return new CellError(n.code);
      case 'miss':
        return null;
      case 'ref':
        return cell(n.c, n.r, n.s);
      case 'range': {
        if ((n.c2 - n.c1 + 1) * (n.r2 - n.r1 + 1) > 200_000) return new CellError('#REF!');
        const vs: Value[] = [];
        // Every cell of the range that isn't ready is named at once, so it's all worked out
        // before the formula is tried again, not one cell per try.
        const w = n.c2 - n.c1 + 1;
        const size = w * (n.r2 - n.r1 + 1);
        let i = 0;
        try {
          for (; i < size; i++) vs.push(cell(n.c1 + (i % w), n.r1 + Math.floor(i / w), n.s));
        } catch (e) {
          if (!(e instanceof Need)) throw e;
          const need = [...e.at];
          for (i++; i < size; i++) {
            try {
              cell(n.c1 + (i % w), n.r1 + Math.floor(i / w), n.s);
            } catch (e2) {
              if (!(e2 instanceof Need)) throw e2;
              need.push(...e2.at);
            }
          }
          throw new Need(need);
        }
        // Kept for VLOOKUP, which needs the rows back.
        return Object.assign(vs, { width: n.c2 - n.c1 + 1 });
      }
      case 'neg': {
        const x = scalar(ev(n.x));
        const v = toNumber(x);
        return isErr(v) ? v : -v;
      }
      case 'pct': {
        const v = toNumber(scalar(ev(n.x)));
        return isErr(v) ? v : v / 100;
      }
      case 'bin': {
        const a = scalar(ev(n.a));
        const b = scalar(ev(n.b));
        if (isErr(a)) return a;
        if (isErr(b)) return b;
        if (n.op === '&') return concat([a, b]);
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) {
          const d = compare(a, b);
          return n.op === '=' ? d === 0 : n.op === '<>' ? d !== 0 : n.op === '<' ? d < 0 : n.op === '>' ? d > 0 : n.op === '<=' ? d <= 0 : d >= 0;
        }
        const x = toNumber(a);
        const y = toNumber(b);
        if (isErr(x)) return x;
        if (isErr(y)) return y;
        if (n.op === '/' && y === 0) return new CellError('#DIV/0!');
        const r = n.op === '+' ? x + y : n.op === '-' ? x - y : n.op === '*' ? x * y : n.op === '/' ? x / y : x ** y;
        return Number.isFinite(r) ? r : new CellError('#NUM!');
      }
      case 'call': {
        if (n.name.startsWith('#NAME:')) return new CellError('#NAME?');
        if (n.name === 'IFERROR') {
          if (n.args.length !== 2) return new CellError('#ERROR!');
          const v = scalar(ev(n.args[0]!));
          return isErr(v) ? scalar(ev(n.args[1]!)) : v;
        }
        if (n.name === 'IF' && n.args.length >= 2) {
          // Only the branch taken is worked out, as in Excel: the other may divide by zero.
          const c = toBool(scalar(ev(n.args[0]!)));
          if (isErr(c)) return c;
          // A result left out (=IF(A1,,5)) is 0, as in Excel.
          const taken = c ? n.args[1]! : n.args[2];
          if (!taken) return false;
          return taken.t === 'miss' ? 0 : scalar(ev(taken));
        }
        if (n.name === 'VLOOKUP') return vlookup(n.args.map(ev));
        const f = FUNCTIONS[n.name];
        if (!f) return new CellError('#NAME?');
        if (n.args.length < f.min || n.args.length > f.max) return new CellError('#ERROR!');
        // A cell given on its own counts as a one-cell range here, as in Excel: SUM(A1) skips text in
        // A1 the way SUM(A1:A1) does, while SUM("2") still reads the text as a number.
        const ranged = AS_RANGE[n.name];
        if (ranged) return f.fn(n.args.map((a, i) => (a.t === 'ref' && (ranged === 'all' || ranged.includes(i)) ? Object.assign([cell(a.c, a.r, a.s)], { width: 1 }) : ev(a))));
        return f.fn(n.args.map(ev));
      }
    }
  };
  const scalar = (a: Arg): Value => (Array.isArray(a) ? (a.length === 1 ? a[0]! : new CellError('#VALUE!')) : a);
  return scalar(ev(node));
}

/**
 * VLOOKUP(value, range, column, [sorted]): the first column is searched, exactly when `sorted` is
 * FALSE, otherwise for the last value not above it in a sorted column (Excel's default).
 */
function vlookup(args: Arg[]): Value {
  const [needle, table, colArg, approx] = args;
  if (!Array.isArray(table) || Array.isArray(needle) || Array.isArray(colArg)) return new CellError('#VALUE!');
  const shape = (table as Value[] & { width?: number }).width;
  const width = shape ?? 1;
  const colNum = toNumber(colArg ?? null);
  if (isErr(colNum)) return colNum;
  // Excel drops the fraction of a column number.
  const col = Math.trunc(colNum);
  if (col < 1 || col > width) return new CellError('#REF!');
  const exact = approx === false || approx === 0;
  const rows = table.length / width;
  let hit = -1;
  for (let r = 0; r < rows; r++) {
    const v = table[r * width]!;
    if (v === null) continue;
    const d = compare(v, needle ?? null);
    if (d === 0) {
      hit = r;
      break;
    }
    if (!exact && d < 0) hit = r;
    if (!exact && d > 0) break;
  }
  return hit < 0 ? new CellError('#N/A') : (table[hit * width + col - 1] ?? null);
}

/** The functions formulas can use, in alphabetical order. */
export function functionNames(): string[] {
  // IFERROR and VLOOKUP are worked out on their own paths, not from FUNCTIONS.
  return [...new Set([...Object.keys(FUNCTIONS), 'IFERROR', 'VLOOKUP'])].sort();
}

/**
 * The functions a formula calls (capitals, as written, unknown ones too), and the cells it reads
 * as {c, r, s}; null when it doesn't parse.
 */
export function formulaParts(src: string): {
  functions: string[];
  cells: { c: number; r: number; s?: string }[];
  ranges: { c1: number; r1: number; c2: number; r2: number; s?: string }[];
} | null {
  let tree: Node;
  try {
    tree = parseFormula(src.replace(/^=/, ''));
  } catch {
    return null;
  }
  const functions: string[] = [];
  const cells: { c: number; r: number; s?: string }[] = [];
  const ranges: { c1: number; r1: number; c2: number; r2: number; s?: string }[] = [];
  const at = (c: number, r: number, s: string | undefined) => cells.push(s === undefined ? { c, r } : { c, r, s });
  const walk = (n: Node) => {
    if (n.t === 'ref') at(n.c, n.r, n.s);
    else if (n.t === 'range') {
      at(n.c1, n.r1, n.s);
      at(n.c2, n.r2, n.s);
      const box = { c1: Math.min(n.c1, n.c2), r1: Math.min(n.r1, n.r2), c2: Math.max(n.c1, n.c2), r2: Math.max(n.r1, n.r2) };
      ranges.push(n.s === undefined ? box : { ...box, s: n.s });
    } else if (n.t === 'neg' || n.t === 'pct') walk(n.x);
    else if (n.t === 'bin') {
      walk(n.a);
      walk(n.b);
    } else if (n.t === 'call') {
      functions.push(n.name.startsWith('#NAME:') ? n.name.slice(6) : n.name);
      n.args.forEach(walk);
    }
  };
  walk(tree);
  return { functions, cells, ranges };
}

/** Cells a formula reads, as names ("A1", "B2:B9", "Costs!B2"), for showing what a cell depends on. */
export function references(src: string): string[] {
  try {
    const out: string[] = [];
    const on = (s: string | undefined) => (s === undefined ? '' : `${sheetRef(s)}!`);
    const walk = (n: Node) => {
      if (n.t === 'ref') out.push(on(n.s) + refName(n.c, n.r));
      else if (n.t === 'range') out.push(`${on(n.s)}${refName(n.c1, n.r1)}:${refName(n.c2, n.r2)}`);
      else if (n.t === 'neg' || n.t === 'pct') walk(n.x);
      else if (n.t === 'bin') {
        walk(n.a);
        walk(n.b);
      } else if (n.t === 'call') n.args.forEach(walk);
    };
    walk(parseFormula(src.replace(/^=/, '')));
    return out;
  } catch {
    return [];
  }
}
