/**
 * Developer answers on the device: IPv4 subnets ("192.168.1.10/24", "subnet 10.0.0.0
 * 255.255.240.0") and cron expressions in plain words ("explain cron 0 9 * * 1-5").
 */
import type { ToolAnswer } from './types';

export type DevIntent = { kind: 'subnet'; ip: number; prefix: number; input: string } | { kind: 'cron'; fields: string[] };

export function detectDev(message: string): DevIntent | null {
  const base = message
    .trim()
    .replace(/^(?:(?:what(?:'s| is)|whats|explain|show me|calculate|describe)\s+)+/i, '')
    .replace(/^the\s+/i, '');
  const s = base.replace(/[?!]+$/, '');
  if (s.length > 120) return null;
  const m = /^(?:(?:ip )?(?:subnet|cidr|network|netmask|range)(?: (?:of|for|info|calculator|details))?:?\s+)?(\d{1,3}(?:\.\d{1,3}){3})\s*(?:\/\s*(\d{1,2})|\s+(?:mask\s+|netmask\s+)?(\d{1,3}(?:\.\d{1,3}){3}))$/i.exec(s);
  if (m) {
    const ip = parseIp(m[1] ?? '');
    const prefix = m[2] !== undefined ? Number(m[2]) : maskPrefix(parseIp(m[3] ?? ''));
    if (ip === null || prefix === null || prefix > 32) return null;
    // A bare "1.2.3.4/5" is clear enough; a bare address and mask needs the word subnet.
    if (m[3] && !/subnet|cidr|network|netmask|range|mask/i.test(s)) return null;
    return { kind: 'subnet', ip, prefix, input: s.replace(/^.*?(\d)/, '$1') };
  }
  // "?" is a cron wildcard, so "cron 0 9 * * ?" keeps it; a "?" stuck to a word is punctuation.
  for (const text of [base.replace(/(\S)[?!]+$/, '$1'), s]) {
    const fields = cronFields(text);
    if (fields) return describeCron(fields) ? { kind: 'cron', fields } : null;
  }
  return null;
}

function cronFields(s: string): string[] | null {
  const m =
    /^(?:(?:the )?cron(?: expression| schedule| job| syntax)?:?\s+)([\w*/,\-? ]+?)(?:\s+(?:in (?:plain )?(?:english|words)|mean))?$/i.exec(s) ??
    /^(?:what does |when does )?(?:cron )?["'`]?([\d*/,\-? A-Za-z]+?)["'`]?(?:\s+(?:mean|run))?\s+(?:in )?cron(?: expression)?(?: mean| run)?$/i.exec(s);
  if (!m) return null;
  const fields = (m[1] ?? '').trim().split(/\s+/);
  return fields.length === 5 && fields.every((f) => /^[\w*/,\-?]+$/.test(f)) ? fields : null;
}

// ---- Subnets ----

export function parseIp(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255 || (p.length > 1 && p.startsWith('0'))) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

export function ipText(n: number): string {
  return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
}

/** Prefix length of a netmask, or null if it isn't one (ones then zeros). */
function maskPrefix(mask: number | null): number | null {
  if (mask === null) return null;
  for (let p = 0; p <= 32; p++) if (maskOf(p) === mask) return p;
  return null;
}

function maskOf(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff - (2 ** (32 - prefix) - 1)) >>> 0;
}

export interface Subnet {
  network: number;
  broadcast: number;
  mask: number;
  first: number;
  last: number;
  usable: number;
  total: number;
}

export function subnet(ip: number, prefix: number): Subnet {
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ip / size) * size;
  const broadcast = network + size - 1;
  // /31 links (RFC 3021) and /32 hosts have no network or broadcast address to set aside.
  const [first, last, usable] = prefix >= 31 ? [network, broadcast, size] : [network + 1, broadcast - 1, size - 2];
  return { network, broadcast, mask: maskOf(prefix), first, last, usable, total: size };
}

function ipKind(ip: number): string {
  const inRange = (base: string, bits: number) => {
    const b = parseIp(base) ?? 0;
    const size = 2 ** (32 - bits);
    return ip >= b && ip < b + size;
  };
  if (inRange('10.0.0.0', 8) || inRange('172.16.0.0', 12) || inRange('192.168.0.0', 16)) return 'private (RFC 1918)';
  if (inRange('127.0.0.0', 8)) return 'loopback';
  if (inRange('169.254.0.0', 16)) return 'link-local';
  if (inRange('100.64.0.0', 10)) return 'shared (carrier-grade NAT)';
  if (inRange('224.0.0.0', 4)) return 'multicast';
  if (inRange('240.0.0.0', 4)) return 'reserved';
  // IANA special-purpose blocks that are not globally reachable.
  if (inRange('0.0.0.0', 8)) return 'this network (not routable)';
  if (inRange('192.0.2.0', 24) || inRange('198.51.100.0', 24) || inRange('203.0.113.0', 24)) return 'documentation (TEST-NET)';
  if (inRange('198.18.0.0', 15)) return 'benchmarking';
  return 'public';
}

// ---- Cron ----

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

interface Field {
  min: number;
  max: number;
  names?: string[];
  /** Index offset for names: months are 1-based. */
  base: number;
  label: (n: number) => string;
  unit: string;
}

const MONTH_FIELD: Field = { min: 1, max: 12, base: 1, names: MONTH_NAMES, label: (n) => MONTHS[n - 1] ?? String(n), unit: 'month' };
const DAY_FIELD: Field = { min: 0, max: 7, base: 0, names: DAY_NAMES, label: (n) => DAYS[n % 7] ?? String(n), unit: 'day of the week' };

const FIELDS: Field[] = [
  { min: 0, max: 59, base: 0, label: String, unit: 'minute' },
  { min: 0, max: 23, base: 0, label: String, unit: 'hour' },
  { min: 1, max: 31, base: 0, label: String, unit: 'day of the month' },
  MONTH_FIELD,
  DAY_FIELD,
];

/** The values a field allows, or null if it's malformed. "*" gives null values (any). */
function expand(text: string, f: Field): { any: boolean; values: number[]; step?: number } | null {
  if (text === '*' || text === '?') return { any: true, values: [] };
  const values = new Set<number>();
  let step: number | undefined;
  for (const part of text.toLowerCase().split(',')) {
    // "*" takes only a step ("*/5"); a range needs two endpoints ("1-5", "mon-fri/2"). "*-5" is not cron.
    const m = /^(?:(\*)|([a-z0-9]+)(?:-([a-z0-9]+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const num = (t: string) => {
      const i = f.names?.indexOf(t) ?? -1;
      if (i >= 0) return i + f.base;
      return /^\d+$/.test(t) ? Number(t) : NaN;
    };
    const star = m[1] === '*';
    const lo = star ? f.min : num(m[2] ?? '');
    const hi = m[3] !== undefined ? num(m[3]) : star || m[4] ? f.max : lo;
    const by = m[4] ? Number(m[4]) : 1;
    if (![lo, hi, by].every(Number.isInteger) || lo < f.min || hi > f.max || lo > hi || by < 1) return null;
    // A step restarts at each hour or day, so "every 7 minutes" is only true when it divides evenly.
    if (m[4] && text.split(',').length === 1 && star && (f.max - f.min + 1) % by === 0) step = by;
    for (let v = lo; v <= hi; v += by) values.add(f.unit === 'day of the week' ? v % 7 : v);
  }
  return { any: false, values: [...values].sort((a, b) => a - b), step };
}

function list(words: string[]): string {
  return words.length <= 2 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** Runs of consecutive values as "Monday to Friday". */
function ranges(values: number[], label: (n: number) => string): string {
  const out: string[] = [];
  for (let i = 0; i < values.length; ) {
    let j = i;
    while (j + 1 < values.length && (values[j + 1] ?? 0) === (values[j] ?? 0) + 1) j++;
    out.push(j - i >= 2 ? `${label(values[i] ?? 0)} to ${label(values[j] ?? 0)}` : values.slice(i, j + 1).map(label).join(', '));
    i = j + 1;
  }
  return list(out.join(', ').split(', '));
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A cron expression in words, or null if it isn't valid five-field cron. */
export function describeCron(fields: string[]): string | null {
  const parsed = fields.map((t, i) => expand(t, FIELDS[i] as Field));
  if (parsed.some((p) => p === null)) return null;
  const [min, hour, dom, mon, dow] = parsed as NonNullable<(typeof parsed)[number]>[];
  if (!min || !hour || !dom || !mon || !dow) return null;
  let when: string;
  if (!min.any && !hour.any && min.values.length * hour.values.length <= 6) {
    when = `at ${list(hour.values.flatMap((h) => min.values.map((m) => `${pad(h)}:${pad(m)}`)))}`;
  } else {
    const minutes = min.any ? 'every minute' : min.step ? `every ${min.step} minutes` : `at minute ${list(min.values.map(String))}`;
    const hours = hour.any ? '' : hour.step ? `, every ${hour.step} hours` : ` past hour ${ranges(hour.values, String)}`;
    when = hour.any && !min.any && !min.step ? `${minutes} of every hour` : `${minutes}${hours}`;
  }
  const parts = [when];
  if (!dom.any) parts.push(`on day ${ranges(dom.values, String)} of the month`);
  if (!dow.any) parts.push(`${dom.any ? 'on' : eitherDay(fields) ? 'or on' : 'and on'} ${ranges(dow.values, DAY_FIELD.label)}`);
  if (!mon.any) parts.push(`in ${ranges(mon.values, MONTH_FIELD.label)}`);
  const text = parts.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Cron runs on either day when both day fields are restricted, unless one of them starts with a star
 * (a stepped wildcard): then both must match, as in Vixie cron and Cronie.
 */
function eitherDay(fields: string[]): boolean {
  const restricted = (t: string) => !/^[*?]$/.test(t);
  const starred = (t: string) => /^[*?]/.test(t);
  const dom = fields[2] ?? '*';
  const dow = fields[4] ?? '*';
  return restricted(dom) && restricted(dow) && !starred(dom) && !starred(dow);
}

// ---- Answers ----

export function answerDev(intent: DevIntent): ToolAnswer {
  if (intent.kind === 'cron') {
    const expr = intent.fields.join(' ');
    const words = describeCron(intent.fields) ?? '';
    const both = eitherDay(intent.fields);
    const note = both ? ' (When both the day of the month and the day of the week are set, cron runs on either.)' : '';
    return {
      tool: 'dev',
      markdown: `\`${expr}\`: **${words}**.${note} Times are in the server's time zone.`,
      card: { label: 'Cron expression', lead: expr, headline: words, sub: `in the server's time zone${both ? '; runs when either day matches' : ''}` },
    };
  }
  const n = subnet(intent.ip, intent.prefix);
  const cidr = `${ipText(n.network)}/${intent.prefix}`;
  const rows = [
    { label: 'Netmask', value: ipText(n.mask) },
    { label: 'Usable hosts', value: `${ipText(n.first)} – ${ipText(n.last)}` },
    { label: 'Broadcast', value: intent.prefix >= 31 ? 'none' : ipText(n.broadcast) },
    { label: 'Wildcard', value: ipText((0xffffffff - n.mask) >>> 0) },
    { label: 'Address type', value: ipKind(intent.ip) },
  ];
  const hosts = `${n.usable.toLocaleString('en-US')} usable host${n.usable === 1 ? '' : 's'}`;
  return {
    tool: 'dev',
    markdown: `${intent.input}: network **${cidr}**, ${hosts} (${ipText(n.first)} – ${ipText(n.last)}), netmask ${ipText(n.mask)}${intent.prefix >= 31 ? '' : `, broadcast ${ipText(n.broadcast)}`}.`,
    card: { label: 'IPv4 subnet', lead: intent.input, headline: cidr, sub: hosts, rows },
  };
}
