/**
 * Fill by example: from a few cells typed in a column, work out how each was made from the other
 * cells of its row ("Ada Lovelace" → "Lovelace, A."), then fill the column's empty cells the same
 * way. A result is a sequence of parts, each a piece of another cell (all of it, one of its words,
 * or a word's first letter, in its own case or changed) or fixed text. The simplest sequence that
 * gives every example wins; fixed letters and digits cost more than a piece of a cell, so "Ada" is
 * read as the first word of the name, not as the text "Ada". Pure, so it's tested without a screen.
 */
import { literal } from './formula';
import type { Grid } from './grid';

type Pick = { kind: 'all' } | { kind: 'word' | 'initial'; i: number };
type Case = 'same' | 'lower' | 'upper' | 'title';
export type Part = { kind: 'text'; text: string } | { kind: 'take'; col: number; pick: Pick; case: Case };

/** Words are runs of letters, digits and their marks (vowel signs, decomposed accents), in any script. */
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const WORD_CH = /[\p{L}\p{M}\p{N}]/u;
// Each cell is split into words once: the search asks for the same cells' words many times.
const split = new Map<string, string[]>();
function words(s: string): string[] {
  let w = split.get(s);
  if (!w) {
    if (split.size >= 2000) split.clear();
    w = s.match(WORD) ?? [];
    split.set(s, w);
  }
  return w;
}
/**
 * A number written in decimal, as its sign, its digits without leading or trailing zeros, and the
 * power of ten of the first digit: "1.50", "1.5" and "15e-1" all give "+15@0", and zero gives "0".
 */
function decimal(s: string): string {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return s;
  const whole = m[2] ?? '';
  const all = whole + (m[3] ?? '');
  const lead = all.length - all.replace(/^0+/, '').length;
  const digits = all.slice(lead).replace(/0+$/, '');
  if (!digits) return '0';
  return `${m[1] === '-' ? '-' : '+'}${digits}@${whole.length - lead - 1 + Number(m[4] ?? 0)}`;
}
/** A word's first letter with any marks on it, whole even beyond 16 bits ("𐐀", "सी"). */
const initial = (word: string) => word.match(/^[^]\p{M}*/u)?.[0];
/**
 * A cell's text as a source or an example, or null for a formula. A leading apostrophe only marks
 * the cell as text (see `literal` in ./formula), so it isn't part of the text.
 */
export function cellText(raw: string | undefined): string | null {
  const t = (raw ?? '').trim();
  if (t.startsWith('=')) return null;
  return (t.startsWith("'") ? t.slice(1) : t).trim();
}
const CASES: Case[] = ['same', 'lower', 'upper', 'title'];

function recase(s: string, c: Case): string {
  if (c === 'lower') return s.toLocaleLowerCase();
  if (c === 'upper') return s.toLocaleUpperCase();
  if (c === 'title') return s.toLocaleLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}])(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase());
  return s;
}

/** What a part gives for a row, or null when the row hasn't that piece (no third word). */
function value(part: Part, row: readonly string[]): string | null {
  if (part.kind === 'text') return part.text;
  const cell = cellText(row[part.col]);
  if (!cell) return null;
  let s: string | undefined;
  if (part.pick.kind === 'all') s = cell;
  else {
    const w = words(cell);
    const word = w[part.pick.i < 0 ? w.length + part.pick.i : part.pick.i];
    s = part.pick.kind === 'word' ? word : word && initial(word);
  }
  return s === undefined ? null : recase(s, part.case);
}

/**
 * A part's cost: a piece of a cell costs 1, a little more the further its word is from an end
 * (so the last name of "Ada King Lovelace" is the last word, not the third), and a case change a
 * little more again. Fixed text costs more than a piece for each letter or digit, so a word of the
 * result, or an initial, is read as a piece of a cell when one fits. (A word of the result is never
 * part fixed text and part piece: see `learn`.)
 */
function cost(part: Part): number {
  if (part.kind === 'text') return 0.1 + 1.5 * words(part.text).join('').length + 0.01 * part.text.length;
  const at = part.pick.kind === 'all' ? 0 : part.pick.i >= 0 ? part.pick.i * 0.02 : (-part.pick.i - 1) * 0.02 + 0.01;
  return 1 + at + (part.pick.kind === 'initial' ? 0.005 : 0) + (part.case === 'same' ? 0 : 0.003);
}

/** Every piece of the row's cells (other than column `skip`). */
function pieces(row: readonly string[], skip: number): Part[] {
  const out: Part[] = [];
  row.forEach((raw, col) => {
    const cell = cellText(raw);
    if (col === skip || !cell) return;
    const n = words(cell).length;
    const picks: Pick[] = [{ kind: 'all' }];
    for (let i = 0; i < n; i++) {
      picks.push({ kind: 'word', i }, { kind: 'word', i: i - n }, { kind: 'initial', i }, { kind: 'initial', i: i - n });
    }
    for (const pick of picks) for (const c of CASES) out.push({ kind: 'take', col, pick, case: c });
  });
  return out;
}

export interface Example {
  row: readonly string[];
  out: string;
}

const MAX_OUT = 200;
const MAX_STEPS = 20000;

/**
 * The cheapest parts that make every example's result from its row, or null. Searched cheapest
 * first over the first example, keeping only sequences whose text so far starts every other
 * example's result.
 */
export function learn(examples: Example[], col: number): Part[] | null {
  const first = examples[0];
  if (!first || examples.some((e) => !e.out || e.out.length > MAX_OUT)) return null;
  const target = first.out;
  // The pieces of the first row, with the text each gives there.
  const takes = pieces(first.row, col)
    .map((p) => ({ p, v: value(p, first.row) }))
    .filter((x): x is { p: Part; v: string } => !!x.v);
  // Within one word of the result, parts are all pieces ("AL" from two initials) or all fixed
  // text: the "l" of a fixed "example.org" isn't taken from "Lovelace".
  // Places are UTF-16 offsets, so the characters either side are read as whole code points, and
  // a place inside a surrogate pair (half of "𐐀") counts as inside a word.
  const alnum = (ch: string | undefined) => !!ch && WORD_CH.test(ch);
  const high = (j: number) => /[\uD800-\uDBFF]/.test(target[j] ?? '');
  const low = (j: number) => /[\uDC00-\uDFFF]/.test(target[j] ?? '');
  const before = (j: number) => (low(j - 1) && high(j - 2) ? target.slice(j - 2, j) : target[j - 1]);
  const after = (j: number) => (j < target.length ? String.fromCodePoint(target.codePointAt(j)!) : undefined);
  const midWord = (j: number) => (high(j - 1) && low(j)) || (alnum(before(j)) && alnum(after(j)));
  type State = { at: number; parts: Part[]; done: string[]; cost: number };
  const queue = new Heap<State>((a, b) => a.cost - b.cost);
  queue.push({ at: 0, parts: [], done: examples.map(() => ''), cost: 0 });
  // The cheapest cost seen at each place in the first result, by what the others have so far.
  const seen = new Map<string, number>();
  for (let steps = 0; queue.size && steps < MAX_STEPS; steps++) {
    const s = queue.pop()!;
    if (s.at === target.length) {
      if (examples.every((e, k) => s.done[k] === e.out)) return s.parts;
      continue;
    }
    const lastText = s.parts.at(-1)?.kind === 'text';
    const key = `${s.at}\u0000${lastText}\u0000${s.done.join('\u0000')}`;
    if ((seen.get(key) ?? Infinity) <= s.cost) continue;
    seen.set(key, s.cost);
    const joins = s.parts.length > 0 && midWord(s.at);
    const next: Part[] = joins && lastText ? [] : takes.filter((t) => target.startsWith(t.v, s.at)).map((t) => t.p);
    // Fixed text: up to the next place a piece of a cell could start (outside a word), or the end.
    if (!(joins && !lastText)) {
      for (let j = s.at + 1; j <= target.length; j++) {
        if (midWord(j)) continue;
        next.push({ kind: 'text', text: target.slice(s.at, j) });
        if (takes.some((t) => target.startsWith(t.v, j))) break;
      }
    }
    for (const part of next) {
      const done: string[] = [];
      let ok = true;
      for (let k = 0; k < examples.length && ok; k++) {
        const v = value(part, examples[k]!.row);
        const d = v === null ? null : s.done[k] + v;
        if (d === null || !examples[k]!.out.startsWith(d)) ok = false;
        else done.push(d);
      }
      if (ok) queue.push({ at: done[0]!.length, parts: [...s.parts, part], done, cost: s.cost + cost(part) });
    }
  }
  return null;
}

/** A binary heap: the least item first. */
class Heap<T> {
  private items: T[] = [];
  constructor(private less: (a: T, b: T) => number) {}
  get size(): number {
    return this.items.length;
  }
  push(item: T): void {
    const a = this.items;
    a.push(item);
    for (let i = a.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (this.less(a[i]!, a[p]!) >= 0) break;
      [a[i], a[p]] = [a[p]!, a[i]!];
      i = p;
    }
  }
  pop(): T | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length && last !== undefined) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l]!, a[m]!) < 0) m = l;
        if (r < a.length && this.less(a[r]!, a[m]!) < 0) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m]!, a[i]!];
        i = m;
      }
    }
    return top;
  }
}

/** The result of `parts` for a row, or null when the row lacks a piece they take. */
export function apply(parts: Part[], row: readonly string[]): string | null {
  let out = '';
  for (const p of parts) {
    const v = value(p, row);
    if (v === null) return null;
    out += v;
  }
  return out;
}

/** A rule that takes something from the row: one made only of fixed text would copy it. */
const useful = (parts: Part[] | null): parts is Part[] => !!parts?.some((p) => p.kind === 'take');
/**
 * A rule the top cell makes on its own that shows it isn't a heading: it takes something from the
 * row and its fixed text has no letters or digits. A heading such as "First name" beside "Name"
 * fits "First " and the word "name", which says nothing about the cells below it.
 */
const ownRule = (parts: Part[] | null): boolean => useful(parts) && parts.every((p) => p.kind === 'take' || words(p.text).length === 0);

/**
 * Fill column `c` by example. The examples are the column's typed cells (not formulas) on rows
 * with something else in them; when no rule fits them all, the top one is left out, as it's
 * likely a heading, unless it makes a rule of its own (see `ownRule`). The cells filled are the empty ones below the top example, on rows with
 * something else in them that has every piece the rule takes.
 */
export function fillByExample(grid: Grid, c: number): { grid: Grid; count: number; examples: number } {
  const hasOther = (row: readonly string[]) => row.some((v, x) => x !== c && !!cellText(v));
  const rows = grid.map((row, r) => ({ row, r })).filter(({ row }) => hasOther(row));
  const typed = rows.filter(({ row }) => !!cellText(row[c]));
  const empty = rows.filter(({ row }) => (row[c] ?? '').trim() === '');
  if (!typed.length || !empty.length) return { grid, count: 0, examples: 0 };
  const tryWith = (ex: typeof typed) => (ex.length ? learn(ex.map(({ row }) => ({ row, out: cellText(row[c])! })), c) : null);
  let used = typed;
  let parts = tryWith(used);
  // Only a top example that fits no rule of its own is taken for a heading.
  if (!parts && typed.length > 1 && !ownRule(tryWith(typed.slice(0, 1)))) {
    used = typed.slice(1);
    parts = tryWith(used);
  }
  if (!useful(parts)) return { grid, count: 0, examples: 0 };
  const top = used[0]!.r;
  // Results are text: keep the apostrophe when the examples were marked as text, and where the
  // result would otherwise read as a formula or lose its own leading apostrophe.
  const marked = used.every(({ row }) => (row[c] ?? '').trim().startsWith("'"));
  // So does a number-like code that would read as a different number: leading zeros ("00123",
  // "007.50"), an exponent ("12E5"), a whole-number part longer than a number holds exactly
  // ("1000000000000000100.0"), or any value the number doesn't give back ("1.23456789012345678",
  // or a tiny one that becomes 0).
  // Formatting zeros don't count: "1.50" and "1.500000000000000" stay numbers.
  const changes = (v: string) => {
    if (!/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v)) return false;
    const n = literal(v);
    if (typeof n !== 'number') return false;
    if (/^[+-]?0\d/.test(v) || /[eE]/.test(v)) return true;
    // The whole-number part counts every digit, trailing zeros too, with or without a ".0".
    if ((/^[+-]?(\d+)/.exec(v)?.[1] ?? '').length > 15) return true;
    return decimal(v) !== decimal(String(n));
  };
  const asCell = (v: string) => (marked || v.startsWith('=') || v.startsWith("'") || changes(v) ? `'${v}` : v);
  const next = grid.map((row) => [...row]);
  let count = 0;
  for (const { row, r } of empty) {
    if (r < top) continue;
    const v = apply(parts, row);
    if (v === null || v === '') continue;
    next[r]![c] = asCell(v);
    count++;
  }
  return { grid: count ? next : grid, count, examples: used.length };
}
