/**
 * Dates and times: "what time is it", "what's the date", "time in Tokyo", "days until Christmas",
 * "what day of the week was July 4 1976". City time zones come from the browser's own list
 * (Intl), so this works offline for most big cities; other places are looked up online.
 */

export type DateIntent =
  | { kind: 'now'; what: 'time' | 'date' | 'day' }
  | { kind: 'time-in'; place: string }
  | { kind: 'until'; label: string; date: Date }
  | { kind: 'weekday'; label: string; date: Date };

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
  return ALIASES[want] ?? null;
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
