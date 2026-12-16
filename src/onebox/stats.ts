/**
 * Statistics over a list of numbers ("average of 3, 5, 9", "stats: 2 4 4 5"), and sorting or
 * de-duplicating a list of numbers or words ("sort: pear, apple, fig"). All on the device.
 */
import { formatNumber } from './calc';
import { codeBlock } from './texttools';
import type { ToolAnswer } from './types';

export type Stat = 'mean' | 'median' | 'mode' | 'sum' | 'range' | 'stdev' | 'variance' | 'min' | 'max' | 'count' | 'all';

export type ListIntent =
  | { kind: 'stats'; stat: Stat; values: number[] }
  | { kind: 'sort'; items: string[]; numeric: boolean; descending: boolean; unique: boolean }
  | { kind: 'unique'; items: string[] };

const STATS: Record<string, Stat> = {
  mean: 'mean',
  average: 'mean',
  avg: 'mean',
  median: 'median',
  mode: 'mode',
  sum: 'sum',
  total: 'sum',
  range: 'range',
  'standard deviation': 'stdev',
  'std dev': 'stdev',
  stdev: 'stdev',
  stddev: 'stdev',
  variance: 'variance',
  min: 'min',
  minimum: 'min',
  smallest: 'min',
  lowest: 'min',
  max: 'max',
  maximum: 'max',
  largest: 'max',
  biggest: 'max',
  highest: 'max',
  count: 'count',
  stats: 'all',
  statistics: 'all',
  'summary statistics': 'all',
  'descriptive statistics': 'all',
};
const STAT_WORD = Object.keys(STATS)
  .sort((a, b) => b.length - a.length)
  .join('|');

const NUM = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|-?\.\d+`;
const MAX_ITEMS = 1000;
/** One number in a list: like NUM, but a grouping comma must end the digits ("10,2000" is two). */
const TOKEN = String.raw`-?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?(?![\d.])|-?\.\d+(?![\d.])`;

export function detectList(message: string): ListIntent | null {
  const s = message
    .trim()
    .replace(/[?!]+$/, '')
    .replace(/^(?:(?:what(?:'s| is| are)|whats|find|calculate|compute|get|give me|show me|please)\s+)+/i, '')
    .replace(/^the\s+/i, '');
  if (s.length > 5000) return null;
  let m = new RegExp(String.raw`^(${STAT_WORD})(?: value)?(?: of| for| in)?(?: the numbers| these(?: numbers)?| this list)?\s*:?\s*\(?([\s\S]+?)\)?\.?$`, 'i').exec(s);
  if (m) {
    const stat = STATS[(m[1] ?? '').toLowerCase()];
    const values = numberList(m[2] ?? '');
    // "the sum of 2 and 3" is the calculator's; "count of 3" isn't a list.
    if (!stat || !values || values.length < (stat === 'sum' ? 3 : 2)) return null;
    return { kind: 'stats', stat, values };
  }
  m = /^sort(?: (?:these|this list|the list|the numbers|the words))?( descending| in descending order| largest first| biggest first| high to low| z to a| reverse| in reverse)?( (?:and )?(?:remove|without) duplicates| uniquely)?\s*:\s*([\s\S]+)$/i.exec(s);
  if (m) {
    const items = itemList(m[3] ?? '');
    if (!items) return null;
    const numeric = items.every((i) => new RegExp(`^(?:${NUM})$`).test(i));
    return { kind: 'sort', items, numeric, descending: Boolean(m[1]), unique: Boolean(m[2]) };
  }
  m = /^(?:remove duplicates(?: from)?|dedupe|de-duplicate|deduplicate|unique (?:items|values) (?:in|of))\s*:\s*([\s\S]+)$/i.exec(s);
  if (m) {
    const items = itemList(m[1] ?? '');
    return items ? { kind: 'unique', items } : null;
  }
  return null;
}

/** Numbers separated by commas, spaces, semicolons or "and". Commas inside 1,234 are grouping. */
function numberList(text: string): number[] | null {
  const t = text.trim().replace(/\s+and\s+/gi, ', ');
  // One left-to-right pass: each token is read once, so no input can make it backtrack. A comma
  // is grouping only before exactly three digits that end the number ("1,234, 5" but "10,2000").
  const token = new RegExp(String.raw`(?:${TOKEN})`, 'y');
  const sep = /\s*[,;\s]\s*/y;
  const nums: number[] = [];
  let i = 0;
  while (i < t.length) {
    if (nums.length) {
      sep.lastIndex = i;
      if (!sep.exec(t)) return null;
      i = sep.lastIndex;
    }
    token.lastIndex = i;
    const m = token.exec(t);
    if (!m) return null;
    nums.push(Number(m[0].replace(/,/g, '')));
    if (nums.length > MAX_ITEMS) return null;
    i = token.lastIndex;
  }
  return nums.length && nums.every(Number.isFinite) ? nums : null;
}

/** Items one per line, or separated by commas or semicolons. */
function itemList(text: string): string[] | null {
  const t = text.trim();
  // With semicolons between items, commas stay inside them ("1,000; 9; 10").
  const parts = (t.includes('\n') ? t.split(/\r?\n/) : t.includes(';') ? t.split(/\s*;\s*/) : t.split(/\s*,\s*/)).map((p) => p.trim().replace(/^[-*•]\s+/, '')).filter(Boolean);
  return parts.length >= 2 && parts.length <= MAX_ITEMS ? parts : null;
}

// ---- The maths ----

export interface Summary {
  count: number;
  sum: number;
  mean: number;
  median: number;
  modes: number[];
  min: number;
  max: number;
  range: number;
  /** Sample standard deviation (n − 1); population is alongside. */
  stdev: number;
  popStdev: number;
  variance: number;
  popVariance: number;
}

export function summarize(values: number[]): Summary {
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = kahanSum(values);
  const mean = sum / n;
  const mid = Math.floor(n / 2);
  const median = n % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  const sq = kahanSum(values.map((v) => (v - mean) ** 2));
  const variance = n > 1 ? sq / (n - 1) : 0;
  const popVariance = sq / n;
  const min = sorted[0] ?? 0;
  const max = sorted[n - 1] ?? 0;
  return {
    count: n,
    sum,
    mean,
    median,
    modes: modes(sorted),
    min,
    max,
    range: max - min,
    stdev: Math.sqrt(variance),
    popStdev: Math.sqrt(popVariance),
    variance,
    popVariance,
  };
}

/** The most frequent values; none when every value appears equally often. */
function modes(sorted: number[]): number[] {
  const counts = new Map<number, number>();
  for (const v of sorted) counts.set(v, (counts.get(v) ?? 0) + 1);
  const top = Math.max(...counts.values());
  if (counts.size > 1 && [...counts.values()].every((c) => c === top)) return [];
  return [...counts].filter(([, c]) => c === top).map(([v]) => v);
}

function kahanSum(values: number[]): number {
  let sum = 0;
  let c = 0;
  for (const v of values) {
    const y = v - c;
    const t = sum + y;
    c = t - sum - y;
    sum = t;
  }
  return sum;
}

export function sortItems(items: string[], numeric: boolean, descending: boolean): string[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const out = [...items].sort(numeric ? (a, b) => Number(a.replace(/,/g, '')) - Number(b.replace(/,/g, '')) : collator.compare);
  return descending ? out.reverse() : out;
}

/** First occurrence of each item, compared without case or surrounding space. */
export function uniqueItems(items: string[]): string[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const key = i.trim().toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---- Answers ----

const STAT_NAME: Record<Exclude<Stat, 'all'>, string> = {
  mean: 'Mean',
  median: 'Median',
  mode: 'Mode',
  sum: 'Sum',
  range: 'Range',
  stdev: 'Standard deviation',
  variance: 'Variance',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count',
};

const f = (v: number) => formatNumber(v, 10);

export function answerList(intent: ListIntent): ToolAnswer {
  switch (intent.kind) {
    case 'stats': {
      const s = summarize(intent.values);
      const rows = [
        { label: 'Count', value: f(s.count) },
        { label: 'Sum', value: f(s.sum) },
        { label: 'Mean', value: f(s.mean) },
        { label: 'Median', value: f(s.median) },
        { label: 'Mode', value: s.modes.length ? s.modes.map(f).join(', ') : 'none' },
        { label: 'Min – max', value: `${f(s.min)} – ${f(s.max)}` },
        { label: 'Range', value: f(s.range) },
        { label: 'Std dev (sample)', value: f(s.stdev) },
        { label: 'Std dev (population)', value: f(s.popStdev) },
      ];
      const lead = `${s.count} numbers`;
      if (intent.stat === 'all') {
        return {
          tool: 'stats',
          markdown: rows.map((r) => `- ${r.label}: **${r.value}**`).join('\n'),
          card: { label: 'Statistics', lead, headline: `Mean ${f(s.mean)}`, rows },
        };
      }
      const value = statValue(intent.stat, s);
      const name = STAT_NAME[intent.stat];
      const sub = intent.stat === 'stdev' ? `sample (n − 1); population ${f(s.popStdev)}` : intent.stat === 'variance' ? `sample (n − 1); population ${f(s.popVariance)}` : undefined;
      return {
        tool: 'stats',
        markdown: `${name} of ${lead}: **${value}**${sub ? ` (${sub})` : ''}`,
        card: { label: 'Statistics', lead: `${name} of ${lead}`, headline: value, sub, rows: rows.filter((r) => r.label !== name) },
      };
    }
    case 'sort': {
      let items = sortItems(intent.items, intent.numeric, intent.descending);
      if (intent.unique) items = uniqueItems(items);
      const how = `${intent.numeric ? (intent.descending ? 'largest first' : 'smallest first') : intent.descending ? 'Z to A' : 'A to Z'}${intent.unique ? ', duplicates removed' : ''}`;
      return { tool: 'stats', markdown: `Sorted ${how}:\n\n${codeBlock(items.join('\n'))}` };
    }
    case 'unique': {
      const items = uniqueItems(intent.items);
      const removed = intent.items.length - items.length;
      return {
        tool: 'stats',
        markdown: `${removed ? `Removed ${removed} duplicate${removed === 1 ? '' : 's'}` : 'No duplicates'}; ${items.length} left:\n\n${codeBlock(items.join('\n'))}`,
      };
    }
  }
}

function statValue(stat: Exclude<Stat, 'all'>, s: Summary): string {
  switch (stat) {
    case 'mode':
      return s.modes.length ? s.modes.map(f).join(', ') : 'none (every value appears equally often)';
    case 'stdev':
      return f(s.stdev);
    case 'variance':
      return f(s.variance);
    default:
      return f(s[stat]);
  }
}
