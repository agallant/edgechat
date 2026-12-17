/**
 * Dates and times: "what time is it", "what's the date", "time in Tokyo", "days until Christmas",
 * "what day of the week was July 4 1976". City time zones come from the browser's own list
 * (Intl), so this works offline for most big cities; other places are looked up online.
 */
import { detectMeeting, type MeetingIntent } from './meetings';

export type DateIntent =
  | { kind: 'now'; what: 'time' | 'date' | 'day' }
  | { kind: 'time-in'; place: string }
  | { kind: 'until'; label: string; date: Date }
  | { kind: 'weekday'; label: string; date: Date }
  /** A wall-clock time in one place, in another. A null place is this device's own zone. */
  | { kind: 'convert'; hour: number; minute: number; from: string | null; to: string | null }
  | MeetingIntent;

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** The next occurrence (today or later) of a month/day. */
/** The next occurrence of month/day on or after today, skipping years where it doesn't exist (Feb 29). */
function next(month: number, day: number, today: Date): Date | null {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // A leap day recurs within 8 years (2096 -> 2104 skips 2100).
  for (let y = today.getFullYear(); y <= today.getFullYear() + 8; y++) {
    const d = valid(y, month, day);
    if (d && d >= start) return d;
  }
  return null;
}

function thanksgiving(year: number): Date {
  const nov1 = new Date(year, 10, 1).getDay();
  return new Date(year, 10, 1 + ((11 - nov1) % 7) + 21);
}

const HOLIDAYS: Record<string, (today: Date) => Date | null> = {
  christmas: (t) => next(11, 25, t),
  'christmas eve': (t) => next(11, 24, t),
  "new year's": (t) => next(0, 1, t),
  'new year': (t) => next(0, 1, t),
  "new year's eve": (t) => next(11, 31, t),
  halloween: (t) => next(9, 31, t),
  "valentine's day": (t) => next(1, 14, t),
  valentines: (t) => next(1, 14, t),
  'valentines day': (t) => next(1, 14, t),
  'independence day': (t) => next(6, 4, t),
  thanksgiving: (t) => {
    const d = thanksgiving(t.getFullYear());
    return d < new Date(t.getFullYear(), t.getMonth(), t.getDate()) ? thanksgiving(t.getFullYear() + 1) : d;
  },
};

/** Parse "July 4 1976", "4 July 1976", "2027-01-01", "march 3", "12/25/2027" (US order). */
export function parseDate(text: string, today: Date): Date | null {
  const s = text.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/,/g, ' ').replace(/\s+/g, ' ');
  const holiday = HOLIDAYS[s.replace(/^the /, '')];
  if (holiday) return holiday(today);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return valid(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return valid(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  const monthRe = MONTHS.map((n) => `${n}|${n.slice(0, 3)}`).join('|');
  m = new RegExp(`^(${monthRe})\\.? (\\d{1,2})(?: (\\d{4}))?$`).exec(s);
  if (m) return withYear(monthIndex(m[1] ?? ''), Number(m[2]), m[3], today);
  m = new RegExp(`^(\\d{1,2}) (${monthRe})\\.?(?: (\\d{4}))?$`).exec(s);
  if (m) return withYear(monthIndex(m[2] ?? ''), Number(m[1]), m[3], today);
  return null;
}

function monthIndex(name: string): number {
  return MONTHS.findIndex((n) => n.startsWith(name.slice(0, 3)));
}

function withYear(month: number, day: number, year: string | undefined, today: Date): Date | null {
  if (year) return valid(Number(year), month, day);
  return next(month, day, today);
}

function valid(y: number, mo: number, d: number): Date | null {
  const date = new Date(y, mo, d);
  date.setFullYear(y); // years < 100 would otherwise map to 19xx
  return date.getMonth() === mo && date.getDate() === d ? date : null;
}

export function detectDate(message: string, today = new Date()): DateIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'");
  if (/^(what(?:'s| is) the )?(current )?time( is it)?( now| right now)?$|^what time is it( now| right now)?$/.test(s)) {
    return { kind: 'now', what: 'time' };
  }
  if (/^(what(?:'s| is) )?(today's date|the date( today)?|today's date today|the date today)$|^what date is it( today)?$/.test(s)) {
    return { kind: 'now', what: 'date' };
  }
  if (/^what day (?:is it|is today)( today)?$|^what(?:'s| is) today$/.test(s)) return { kind: 'now', what: 'day' };
  let m = /^(?:what(?:'s| is) the )?(?:current )?(?:local )?time (?:is it )?(?:right now |now )?in ([a-z .'-]{2,60})$|^what time is it (?:right now |now )?in ([a-z .'-]{2,60})$/.exec(s);
  if (m) return { kind: 'time-in', place: (m[1] ?? m[2] ?? '').trim() };
  const convert = detectConvert(s);
  if (convert) return convert;
  const meeting = detectMeeting(s);
  if (meeting) return meeting;
  m = /^(?:how (?:many|long) )?(?:days? )?(?:is it )?(?:left )?(?:until|till|til|to|before) (.+)$/.exec(s);
  if (m && /^how |^days? /.test(s)) {
    const label = (m[1] ?? '').replace(/^the /, '');
    const date = parseDate(label, today);
    if (date) return { kind: 'until', label, date };
  }
  m = /^(?:what|which) day(?: of the week)? (?:was|is|will be|will) (.+?)(?: be)?(?: on)?$/.exec(s);
  if (m) {
    const label = m[1] ?? '';
    const date = parseDate(label, today);
    if (date) return { kind: 'weekday', label, date };
  }
  return null;
}

/** Whole days from today to `date` (negative if past). */
export function daysBetween(today: Date, date: Date): number {
  const a = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const b = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((b - a) / 86_400_000);
}

/** Find an IANA time zone for a city using the browser's own zone list ("new york" -> America/New_York). */
export function zoneForCity(place: string): string | null {
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  const zones = supported ? supported('timeZone') : [];
  const want = place.toLowerCase().replace(/[^a-z]/g, '');
  if (!want) return null;
  for (const z of zones) {
    const city = z.split('/').pop()?.toLowerCase().replace(/[^a-z]/g, '');
    if (city === want) return z;
  }
  return own(ALIASES, want) ?? null;
}

// Common places whose zone isn't named after them.
const ALIASES: Record<string, string> = {
  sanfrancisco: 'America/Los_Angeles',
  seattle: 'America/Los_Angeles',
  boston: 'America/New_York',
  washington: 'America/New_York',
  washingtondc: 'America/New_York',
  miami: 'America/New_York',
  atlanta: 'America/New_York',
  dallas: 'America/Chicago',
  houston: 'America/Chicago',
  austin: 'America/Chicago',
  beijing: 'Asia/Shanghai',
  mumbai: 'Asia/Kolkata',
  delhi: 'Asia/Kolkata',
  newdelhi: 'Asia/Kolkata',
  bangalore: 'Asia/Kolkata',
  osaka: 'Asia/Tokyo',
  kyoto: 'Asia/Tokyo',
  hongkong: 'Asia/Hong_Kong',
  uk: 'Europe/London',
  england: 'Europe/London',
  japan: 'Asia/Tokyo',
  india: 'Asia/Kolkata',
  china: 'Asia/Shanghai',
  france: 'Europe/Paris',
  germany: 'Europe/Berlin',
  spain: 'Europe/Madrid',
  italy: 'Europe/Rome',
  australia: 'Australia/Sydney',
  canberra: 'Australia/Sydney',
  toronto: 'America/Toronto',
  montreal: 'America/Toronto',
  vancouver: 'America/Vancouver',
  hawaii: 'Pacific/Honolulu',
};

export function formatTimeIn(zone: string, now = new Date()): { time: string; date: string; offset: string } {
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(now);
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: zone }).format(now);
  const offset =
    new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(now)
      .find((p) => p.type === 'timeZoneName')?.value ?? '';
  return { time, date, offset };
}

// ---- Converting a time between places ----

const CLOCK = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?|(noon|midday|midnight)`;
// "z" (Zulu, UTC) is the one place name a single letter long.
const PLACE = String.raw`(z|[a-z][a-z .'-]{1,40}?)`;
// The last place takes the rest of the message; placeOf drops a trailing "time" ("tokyo time").
const LAST_PLACE = String.raw`(z|[a-z][a-z .'-]{1,45})`;
const LOCAL = /^(?:my time|my time zone|local time|local|here|my zone)$/;

function detectConvert(s: string): DateIntent | null {
  // "3pm london in tokyo", "what time is 3pm london time in tokyo", "15:00 utc to local time",
  // "convert 9am pst to cet", "when it's 9am in tokyo what time is it in london"
  let m = new RegExp(
    String.raw`^(?:what time is |what's |whats |convert |when is )?(?:${CLOCK})(?: in)? ${PLACE}(?: time)? (?:in|to|for|into) ${LAST_PLACE}$`,
  ).exec(s);
  m ??= new RegExp(String.raw`^(?:when|if) it(?:'s| is) (?:${CLOCK}) in ${PLACE},? what time is it in ${LAST_PLACE}$`).exec(s);
  if (!m) return null;
  const clock = clockOf(m[1], m[2], m[3], m[4]);
  if (!clock) return null;
  const from = placeOf(m[5] ?? '');
  const to = placeOf(m[6] ?? '');
  if (from === undefined || to === undefined || from === to) return null;
  return { kind: 'convert', ...clock, from, to };
}

function clockOf(h?: string, min?: string, ampm?: string, word?: string): { hour: number; minute: number } | null {
  if (word) return { hour: word === 'midnight' ? 0 : 12, minute: 0 };
  let hour = Number(h);
  const minute = Number(min ?? 0);
  // A bare number ("3 london in tokyo") is too vague: ask for am/pm or hh:mm.
  if (!ampm && min === undefined) return null;
  if (minute > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    const pm = ampm.startsWith('p');
    hour = (hour % 12) + (pm ? 12 : 0);
  } else if (hour > 23) return null;
  return { hour, minute };
}

/** A place or zone name, null for "my time", undefined for something that can't be a place. */
function placeOf(text: string): string | null | undefined {
  const t = text.trim().replace(/^the /, '');
  if (LOCAL.test(t)) return null;
  const place = t.replace(/ time$/, '').trim();
  return place.length >= 2 || place === 'z' ? place : undefined;
}

/** Zone abbreviations people type. Each maps to a place, so summer time is handled for them. */
const ABBREVIATIONS: Record<string, string> = {
  utc: 'UTC',
  gmt: 'UTC',
  z: 'UTC',
  zulu: 'UTC',
  et: 'America/New_York',
  est: 'America/New_York',
  edt: 'America/New_York',
  eastern: 'America/New_York',
  ct: 'America/Chicago',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  central: 'America/Chicago',
  mt: 'America/Denver',
  mst: 'America/Denver',
  mdt: 'America/Denver',
  mountain: 'America/Denver',
  pt: 'America/Los_Angeles',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
  pacific: 'America/Los_Angeles',
  bst: 'Europe/London',
  cet: 'Europe/Paris',
  cest: 'Europe/Paris',
  ist: 'Asia/Kolkata',
  jst: 'Asia/Tokyo',
  aest: 'Australia/Sydney',
  aedt: 'Australia/Sydney',
};

/** A time zone for a place name or a zone abbreviation, from the browser's own data. */
export function zoneFor(place: string): string | null {
  const key = place.toLowerCase().replace(/[^a-z]/g, '');
  return own(ABBREVIATIONS, key) ?? zoneForCity(place);
}

/** A map's own entry, never one inherited from Object ("constructor", "tostring"). */
function own(map: Record<string, string>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

const wallClocks = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone, reused: building them is the slow part of `zoneOffset`. */
function wallClock(zone: string): Intl.DateTimeFormat {
  let f = wallClocks.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    if (wallClocks.size > 64) wallClocks.clear();
    wallClocks.set(zone, f);
  }
  return f;
}

/** Minutes a zone is ahead of UTC at an instant. */
export function zoneOffset(zone: string, at: Date): number {
  const parts = wallClock(zone).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/** The calendar day it is now in a zone. */
function todayIn(zone: string, now: Date): { y: number; m: number; d: number } {
  const local = new Date(now.getTime() + zoneOffset(zone, now) * 60_000);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
}

/**
 * The instant when the wall clock in `zone` shows hour:minute today (that zone's today). In the
 * hour skipped when clocks go forward, the time is read as if the clocks hadn't changed yet.
 */
export function instantAt(zone: string, hour: number, minute: number, now = new Date()): Date {
  const { y, m, d } = todayIn(zone, now);
  const wall = Date.UTC(y, m, d, hour, minute);
  const first = wall - zoneOffset(zone, new Date(wall)) * 60_000;
  // A second pass settles a guess that landed on the other side of a change of offset.
  const second = wall - zoneOffset(zone, new Date(first)) * 60_000;
  const shows = (t: number) => t + zoneOffset(zone, new Date(t)) * 60_000 === wall;
  if (shows(second)) return new Date(second);
  if (shows(first)) return new Date(first);
  // In the skipped hour neither guess shows that time: take the later, just after the change.
  return new Date(Math.max(first, second));
}
