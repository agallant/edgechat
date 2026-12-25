/**
 * Structured facts from Wikidata (free, no key): "population of France", "capital of Peru",
 * "how tall is Mount Everest", "when was Ada Lovelace born", "who is the CEO of Apple". The
 * question is matched to one property from a short list, the subject is looked up by name, and
 * only that one property is fetched, so the answer is the stored value, not a model's reading of
 * it. Only the subject's name and the property are sent.
 */
import { getJSON } from './net';
import type { ToolAnswer } from './types';

export interface FactIntent {
  /** What was asked, e.g. "population". */
  fact: FactKind;
  /** The subject, as written ("France", "mount everest"). */
  subject: string;
}

type FactKind =
  | 'population'
  | 'capital'
  | 'area'
  | 'height'
  | 'elevation'
  | 'length'
  | 'currency'
  | 'language'
  | 'head of state'
  | 'head of government'
  | 'born'
  | 'age'
  | 'died'
  | 'founded'
  | 'founder'
  | 'ceo'
  | 'headquarters'
  | 'author'
  | 'director'
  | 'calling code'
  | 'continent';

interface Spec {
  /** Wikidata properties to try, in order. */
  props: string[];
  /** Shown above the value. */
  label: string;
  /** Several current values (languages, currencies) rather than one. */
  many?: boolean;
}

const SPECS: Record<FactKind, Spec> = {
  population: { props: ['P1082'], label: 'Population' },
  capital: { props: ['P36'], label: 'Capital', many: true },
  area: { props: ['P2046'], label: 'Area' },
  height: { props: ['P2048', 'P2044'], label: 'Height' },
  elevation: { props: ['P2044', 'P2048'], label: 'Elevation' },
  length: { props: ['P2043'], label: 'Length' },
  currency: { props: ['P38'], label: 'Currency', many: true },
  language: { props: ['P37'], label: 'Official languages', many: true },
  'head of state': { props: ['P35'], label: 'Head of state' },
  'head of government': { props: ['P6'], label: 'Head of government' },
  born: { props: ['P569'], label: 'Born' },
  age: { props: ['P569'], label: 'Age' },
  died: { props: ['P570'], label: 'Died' },
  founded: { props: ['P571'], label: 'Founded' },
  founder: { props: ['P112'], label: 'Founded by', many: true },
  ceo: { props: ['P169'], label: 'Chief executive' },
  headquarters: { props: ['P159'], label: 'Headquarters' },
  author: { props: ['P50'], label: 'Author', many: true },
  director: { props: ['P57'], label: 'Director', many: true },
  'calling code': { props: ['P474'], label: 'Calling code' },
  continent: { props: ['P30'], label: 'Continent', many: true },
};

const SUBJECT = String.raw`(.{2,60}?)`;
const WH = String.raw`^(?:(?:what|who|when|where|which)(?:'s| is| are| was| were)? )?(?:the )?`;

/** Question shapes, each with the fact it asks for; the subject is the first capture. */
const PATTERNS: [RegExp, FactKind][] = [
  [new RegExp(`${WH}(?:current |total )?population of ${SUBJECT}$`), 'population'],
  [new RegExp(`^how many (?:people|inhabitants|residents) (?:live|are there|are living) in ${SUBJECT}$`), 'population'],
  [new RegExp(`^${SUBJECT}(?:'s)? population$`), 'population'],
  [new RegExp(`${WH}capital (?:city )?of ${SUBJECT}$`), 'capital'],
  [new RegExp(`^${SUBJECT}'s capital(?: city)?$`), 'capital'],
  [new RegExp(`${WH}(?:total |land )?area of ${SUBJECT}$`), 'area'],
  [new RegExp(`^how (?:big|large) is ${SUBJECT}(?: in (?:square )?(?:km|kilometres|kilometers|miles|km2|km²))?$`), 'area'],
  [new RegExp(`^how tall (?:is|was) ${SUBJECT}$`), 'height'],
  [new RegExp(`${WH}height of ${SUBJECT}$`), 'height'],
  [new RegExp(`^how high is ${SUBJECT}$`), 'elevation'],
  [new RegExp(`${WH}(?:elevation|altitude) of ${SUBJECT}$`), 'elevation'],
  [new RegExp(`^how long is (?:the )?${SUBJECT}(?: river)?$`), 'length'],
  [new RegExp(`${WH}length of ${SUBJECT}$`), 'length'],
  [new RegExp(`${WH}(?:official )?currency (?:of|in|used in) ${SUBJECT}$`), 'currency'],
  [new RegExp(`^what currency (?:does|do) ${SUBJECT} use$`), 'currency'],
  [new RegExp(`${WH}(?:official |national )?languages? (?:of|in|spoken in) ${SUBJECT}$`), 'language'],
  [new RegExp(`^what languages? (?:is|are) spoken in ${SUBJECT}$`), 'language'],
  [new RegExp(`^what languages? (?:do|does) (?:they|people) speak in ${SUBJECT}$`), 'language'],
  [new RegExp(`${WH}(?:current )?(?:president|head of state|king|queen|monarch) of ${SUBJECT}$`), 'head of state'],
  [new RegExp(`${WH}(?:current )?(?:prime minister|head of government|premier|chancellor|mayor) of ${SUBJECT}$`), 'head of government'],
  [new RegExp(`^when (?:was|is) ${SUBJECT} born$`), 'born'],
  [new RegExp(`${WH}(?:date of birth|birthday|birth date|birthdate) of ${SUBJECT}$`), 'born'],
  [new RegExp(`^${SUBJECT}'s (?:date of birth|birthday|birth date|birthdate)$`), 'born'],
  [new RegExp(`^how old (?:is|was) ${SUBJECT}$`), 'age'],
  [new RegExp(`^when did ${SUBJECT} die$`), 'died'],
  [new RegExp(`^when was ${SUBJECT} (?:founded|established|formed|created|incorporated)$`), 'founded'],
  [new RegExp(`^who (?:founded|started|established|created) ${SUBJECT}$`), 'founder'],
  [new RegExp(`${WH}founders? of ${SUBJECT}$`), 'founder'],
  [new RegExp(`${WH}(?:current )?(?:ceo|chief executive|chief executive officer) of ${SUBJECT}$`), 'ceo'],
  [new RegExp(`^who runs ${SUBJECT}$`), 'ceo'],
  [new RegExp(`${WH}headquarters of ${SUBJECT}$`), 'headquarters'],
  [new RegExp(`^where (?:is|are) ${SUBJECT} (?:headquartered|based)$`), 'headquarters'],
  [new RegExp(`^where (?:is|are) (?:the )?headquarters of ${SUBJECT}$`), 'headquarters'],
  [new RegExp(`^who wrote ${SUBJECT}$`), 'author'],
  [new RegExp(`${WH}author of ${SUBJECT}$`), 'author'],
  [new RegExp(`^who directed ${SUBJECT}$`), 'director'],
  [new RegExp(`${WH}director of (?:the (?:film|movie) )?${SUBJECT}$`), 'director'],
  [new RegExp(`${WH}(?:international )?(?:calling|dialing|dialling|phone|telephone|country) code (?:of|for) ${SUBJECT}$`), 'calling code'],
  [new RegExp(`^(?:what|which) continent is ${SUBJECT} (?:in|on|part of)$`), 'continent'],
  [new RegExp(`^${SUBJECT} is (?:in|on) (?:what|which) continent$`), 'continent'],
];

/** Subjects that are about the conversation, not something Wikidata knows ("who wrote this"). */
const NOT_A_SUBJECT = /^(?:this|that|these|those|it|they|them|he|she|you|me|my|your|our|their|his|her|its|a|an|some|any|the (?:above|following|text|poem|story|code|song|letter|email|essay))\b/;

export function detectFact(message: string): FactIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:please|hey|ok|so),? )?(?:(?:can|could) you )?(?:tell me |do you know |i (?:want|would like|'d like) to know )/, '')
    .replace(/ (?:right now|currently|today|now|nowadays|these days|in total|exactly|approximately|roughly)$/, '');
  if (s.length > 100 || s.includes('\n')) return null;
  for (const [re, fact] of PATTERNS) {
    const m = re.exec(s);
    if (!m) continue;
    const subject = (m[1] ?? '').replace(/^the /, (t) => (fact === 'author' || fact === 'director' ? t : '')).trim();
    if (subject.length < 2 || NOT_A_SUBJECT.test(subject)) return null;
    // A number or a sum, which other tools handle ("population of 5 cities" is a chat question).
    if (/\d/.test(subject) && fact !== 'author' && fact !== 'director') return null;
    return { fact, subject };
  }
  return null;
}

// ---- Wikidata ----

const API = 'https://www.wikidata.org/w/api.php';
const SERVICE = 'Wikidata';

interface Snak {
  snaktype?: string;
  datavalue?: { type: string; value: unknown };
}
interface Statement {
  rank?: 'preferred' | 'normal' | 'deprecated';
  mainsnak?: Snak;
  qualifiers?: Record<string, Snak[]>;
}
interface SearchHit {
  id: string;
  label?: string;
  description?: string;
}
interface Quantity {
  amount: string;
  unit: string;
}
interface Time {
  time: string;
  precision: number;
}

const url = (params: Record<string, string>) => `${API}?${new URLSearchParams({ format: 'json', origin: '*', ...params })}`;

async function search(subject: string): Promise<SearchHit[]> {
  const r = await getJSON<{ search?: SearchHit[] }>(url({ action: 'wbsearchentities', search: subject, language: 'en', uselang: 'en', type: 'item', limit: '4' }), SERVICE);
  return r.search ?? [];
}

async function claims(id: string, prop: string): Promise<Statement[]> {
  const r = await getJSON<{ claims?: Record<string, Statement[]> }>(url({ action: 'wbgetclaims', entity: id, property: prop }), SERVICE);
  return r.claims?.[prop] ?? [];
}

async function labels(ids: string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const r = await getJSON<{ entities?: Record<string, { labels?: Record<string, { value: string }> }> }>(
    url({ action: 'wbgetentities', ids: ids.slice(0, 50).join('|'), props: 'labels', languages: 'en' }),
    SERVICE,
  );
  const out: Record<string, string> = {};
  for (const [id, e] of Object.entries(r.entities ?? {})) {
    const v = e.labels?.en?.value;
    if (v) out[id] = v;
  }
  return out;
}

const qualifierTime = (s: Statement, p: string): string | null => {
  const v = s.qualifiers?.[p]?.[0]?.datavalue?.value as Time | undefined;
  return v?.time ?? null;
};

/**
 * The statements to show: never deprecated ones, only current ones (started, by its start time,
 * and not ended, by its end time, at `now`), and of those the preferred ones when there are any.
 * None when nothing is current, so the question is looked up instead of answered from the past.
 * For a value that changes over time (population), the latest.
 */
export function bestStatements(list: Statement[], many: boolean, now = new Date()): Statement[] {
  const today = wikidataTime(now);
  /** Whether a preferred statement may hold today, but its start or end can't say. */
  let unsurePreferred = false;
  const usable = list.filter((s) => {
    if (s.rank === 'deprecated' || s.mainsnak?.snaktype !== 'value' || !s.mainsnak.datavalue) return false;
    const start = sinceToday(s, 'P580', today);
    const end = sinceToday(s, 'P582', today);
    // A start or end known only to the year or month we're in (2026, asked in 2026) leaves it
    // unknown whether the statement holds today: dropped, so the question is looked up instead.
    const current = (start === null || start === 'before') && (end === null || end === 'after');
    if (!current && s.rank === 'preferred' && start !== 'after' && end !== 'before') unsurePreferred = true;
    return current;
  });
  const preferred = usable.filter((s) => s.rank === 'preferred');
  // Nor is a normal-rank value shown in place of a preferred one that may be the current one.
  if (!preferred.length && unsurePreferred) return [];
  const pool = preferred.length ? preferred : usable;
  if (many) return pool;
  // The latest "point in time" (P585) or "start time" (P580), when the statements carry one.
  const when = (s: Statement) => qualifierTime(s, 'P585') ?? qualifierTime(s, 'P580') ?? '';
  const sorted = [...pool].sort((a, b) => compareTime(when(b), when(a)));
  return sorted.slice(0, 1);
}

/**
 * Whether a statement's start or end time (qualifier `p`) falls before today, after it, or in
 * the period that holds today at its own precision ('unknown'); null when there's none.
 */
function sinceToday(s: Statement, p: string, today: string): 'before' | 'after' | 'unknown' | null {
  const v = s.qualifiers?.[p]?.[0]?.datavalue?.value as Time | undefined;
  if (!v?.time) return null;
  const precision = v.precision ?? 11;
  if (precision < 11) {
    const year = (t: string) => Number(t.slice(0, t.indexOf('-', 1)));
    const [ty, vy] = [year(today), year(v.time)];
    if (precision === 10) {
      const month = (t: string) => t.slice(t.indexOf('-', 1) + 1, t.indexOf('-', 1) + 3);
      if (ty === vy && month(today) === month(v.time)) return 'unknown';
    } else {
      // A year, decade, century or millennium: the span of years it names.
      const span = precision >= 9 ? 1 : 10 ** (9 - precision);
      const from = Math.floor(vy / span) * span;
      if (ty >= from && ty < from + span) return 'unknown';
    }
  }
  return compareTime(v.time, today) <= 0 ? 'before' : 'after';
}

/** A date in Wikidata's form, "+2026-12-24T00:00:00Z", to compare with statement times. */
function wikidataTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `+${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T00:00:00Z`;
}

/** Wikidata times are "+2024-01-01T00:00:00Z" or "-0500-…": compare by signed year, then the rest. */
function compareTime(a: string, b: string): number {
  const year = (t: string) => (t ? Number(t.slice(0, t.indexOf('-', 1))) : -Infinity);
  return year(a) - year(b) || a.slice(a.indexOf('-', 1)).localeCompare(b.slice(b.indexOf('-', 1)));
}

const UNITS: Record<string, [string, number?]> = {
  Q11573: ['m'],
  Q828224: ['km'],
  Q174728: ['cm'],
  Q3710: ['ft'],
  Q253276: ['miles'],
  Q712226: ['km²'],
  Q25343: ['m²'],
  Q232291: ['square miles'],
  Q35852: ['hectares'],
  Q11570: ['kg'],
};

/** Feet for heights and miles for lengths, beside metric, for readers in the US. */
const IMPERIAL: Record<string, [string, number]> = {
  m: ['ft', 3.28084],
  km: ['miles', 0.621371],
  'km²': ['sq mi', 0.386102],
  cm: ['in', 0.393701],
};

export function formatQuantity(q: Quantity): string {
  const amount = Number(q.amount);
  const unitId = q.unit.split('/').pop() ?? '';
  const unit = UNITS[unitId]?.[0] ?? '';
  const n = (v: number, digits = 0) => v.toLocaleString('en', { maximumFractionDigits: digits });
  if (!unit) return n(amount);
  const metric = `${n(amount, amount < 100 ? 2 : 0)} ${unit}`;
  const imp = IMPERIAL[unit];
  return imp ? `${metric} (${n(amount * imp[1], amount * imp[1] < 100 ? 1 : 0)} ${imp[0]})` : metric;
}

/** A population in words for the headline: "68.4 million". */
function roughCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toLocaleString('en', { maximumFractionDigits: 2 })} billion`;
  if (n >= 1e6) return `${(n / 1e6).toLocaleString('en', { maximumFractionDigits: 1 })} million`;
  return n.toLocaleString('en');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A Wikidata time at its own precision: "10 December 1815", "May 1804", "1976", "c. 500 BC". */
export function formatTime(t: Time): string {
  const m = /^([+-])(\d+)-(\d\d)-(\d\d)/.exec(t.time);
  if (!m) return t.time;
  const year = Number(m[2]);
  const bc = m[1] === '-';
  const y = bc ? `${year} BC` : String(year);
  if (t.precision >= 11) return `${Number(m[4])} ${MONTHS[Number(m[3]) - 1]} ${y}`;
  if (t.precision === 10) return `${MONTHS[Number(m[3]) - 1]} ${y}`;
  if (t.precision === 9) return y;
  if (t.precision === 8) return `the ${Math.floor(year / 10) * 10}s${bc ? ' BC' : ''}`;
  if (t.precision === 7) return `the ${ordinal(Math.ceil(year / 100))} century${bc ? ' BC' : ''}`;
  return y;
}

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** Whole years between two Wikidata day-precision times (or now). */
export function yearsBetween(from: Time, to: Time | Date): number | null {
  const parse = (t: Time) => /^\+(\d+)-(\d\d)-(\d\d)/.exec(t.time);
  const a = parse(from);
  if (!a || from.precision < 11) return null;
  let y2: number, m2: number, d2: number;
  if (to instanceof Date) [y2, m2, d2] = [to.getFullYear(), to.getMonth() + 1, to.getDate()];
  else {
    const b = parse(to);
    if (!b || to.precision < 11) return null;
    [y2, m2, d2] = [Number(b[1]), Number(b[2]), Number(b[3])];
  }
  const [y1, m1, d1] = [Number(a[1]), Number(a[2]), Number(a[3])];
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}

/** Wikidata had nothing for this question: the app looks it up as it otherwise would. */
export class NoFact extends Error {
  constructor(intent: FactIntent) {
    super(`Wikidata has no ${SPECS[intent.fact].label.toLowerCase()} for “${intent.subject}”.`);
  }
}

export async function getFact(intent: FactIntent, now = new Date()): Promise<ToolAnswer> {
  const spec = SPECS[intent.fact];
  const hits = await search(intent.subject);
  // The best-matching item that has the property: "Everest" finds Mount Everest, not a film.
  for (const hit of hits.slice(0, 3)) {
    for (const prop of spec.props) {
      const found = bestStatements(await claims(hit.id, prop), !!spec.many, now);
      if (!found.length) continue;
      const extra = intent.fact === 'age' ? bestStatements(await claims(hit.id, 'P570'), false, now) : [];
      return answer(intent, hit, prop, found, extra, now);
    }
  }
  throw new NoFact(intent);
}

async function answer(intent: FactIntent, hit: SearchHit, prop: string, found: Statement[], died: Statement[], now: Date): Promise<ToolAnswer> {
  const spec = SPECS[intent.fact];
  const values = found.map((s) => s.mainsnak?.datavalue).filter((v): v is { type: string; value: unknown } => !!v);
  const itemIds = values.filter((v) => v.type === 'wikibase-entityid').map((v) => (v.value as { id: string }).id);
  // The subject's own label is known already, and a value can be the subject itself (Singapore's
  // capital is Singapore).
  const names = { ...(hit.label && { [hit.id]: hit.label }), ...(await labels([hit.id, ...itemIds].filter((id) => !hit.label || id !== hit.id))) };
  const subject = hit.label ?? names[hit.id] ?? intent.subject;
  const label = prop === 'P2044' && intent.fact === 'height' ? 'Elevation' : prop === 'P2048' && intent.fact === 'elevation' ? 'Height' : spec.label;

  const text = (v: { type: string; value: unknown }): string => {
    switch (v.type) {
      case 'wikibase-entityid': {
        const id = (v.value as { id: string }).id;
        return names[id] ?? id;
      }
      case 'quantity':
        return formatQuantity(v.value as Quantity);
      case 'time':
        return formatTime(v.value as Time);
      case 'monolingualtext':
        return (v.value as { text: string }).text;
      case 'string':
        return String(v.value);
      default:
        return '';
    }
  };

  let headline = values.map(text).filter(Boolean).join(', ');
  let sub: string | undefined;
  const asOf = found[0] && (qualifierTime(found[0], 'P585') ?? qualifierTime(found[0], 'P580'));
  const asOfYear = asOf ? /^[+-](\d+)/.exec(asOf)?.[1] : undefined;

  if (intent.fact === 'population' && values[0]?.type === 'quantity') {
    const n = Number((values[0].value as Quantity).amount);
    headline = roughCount(n);
    sub = `${n.toLocaleString('en')}${asOfYear ? ` (${asOfYear})` : ''}`;
  } else if (intent.fact === 'age' && values[0]?.type === 'time') {
    const born = values[0].value as Time;
    const end = died[0]?.mainsnak?.datavalue?.value as Time | undefined;
    const years = yearsBetween(born, end ?? now);
    if (years === null) headline = `Born ${formatTime(born)}`;
    else if (end) {
      headline = `Died at ${years}`;
      sub = `${formatTime(born)} – ${formatTime(end)}`;
    } else {
      headline = `${years} years old`;
      sub = `Born ${formatTime(born)}`;
    }
  } else if (intent.fact === 'head of state' || intent.fact === 'head of government' || intent.fact === 'ceo') {
    // Only a start time says since when; a point in time doesn't.
    const since = found[0]?.qualifiers?.P580?.[0]?.datavalue?.value as Time | undefined;
    if (since?.time) sub = `Since ${formatTime(since)}`;
  }
  if (!headline) throw new NoFact(intent);
  const src = { title: `${subject} — Wikidata`, url: `https://www.wikidata.org/wiki/${hit.id}` };
  const lead = intent.fact === 'age' ? 'Age' : label;
  return {
    tool: 'facts',
    markdown: `**${lead}** of ${subject}: **${headline}**${sub ? ` (${sub})` : ''}, according to Wikidata.`,
    card: {
      label: `Wikidata · ${subject}`,
      lead,
      headline,
      ...(sub && { sub }),
      ...(hit.description && { note: hit.description }),
    },
    sources: [src],
  };
}
