/**
 * Dates as spreadsheets keep them: a serial number of days, 1 being 1 January 1900 and the fraction
 * the time of day, the way Excel counts them (1900 taken as a leap year, as Excel and Lotus did, so
 * serials match from 1 March 1900 on). A date has no time zone: it's the calendar day as written.
 */

const DAY = 86_400_000;
/** 30 December 1899, UTC: serial 0 for every date after February 1900. */
const EPOCH = Date.UTC(1899, 11, 30);
/** The last serial a date can have: 31 December 9999, as in Excel. */
export const MAX_SERIAL = 2_958_465;

export interface DateParts {
  y: number;
  m: number;
  d: number;
  /** Seconds since midnight. */
  secs: number;
}

/** The serial for a calendar date; months and days out of range roll over, as DATE does. Null when it's before 1900 or after 9999. */
export function serialOf(y: number, m: number, d: number): number | null {
  // Years 0 to 1899 are taken as 1900 to 3799, as Excel does.
  const year = y < 1900 ? y + 1900 : y;
  if (year < 1900 || year > 9999) return null;
  // The first of the month (months out of range rolled into years), then the days counted on from
  // it in Excel's serials, so a day past February 1900's 28th is its 29 February, serial 60.
  const months = year * 12 + (m - 1);
  const t = new Date(0);
  t.setUTCFullYear(Math.floor(months / 12), ((months % 12) + 12) % 12, 1);
  t.setUTCHours(0, 0, 0, 0);
  let first = Math.round((t.getTime() - EPOCH) / DAY);
  // Before March 1900 Excel counts one day fewer (its 29 February 1900 doesn't exist here).
  if (first < 61) first -= 1;
  const serial = first + d - 1;
  return serial >= 0 && serial <= MAX_SERIAL ? serial : null;
}

/** A serial's calendar date and time of day, or null when it isn't one (negative, past 9999, not finite). */
export function partsOf(serial: number): DateParts | null {
  if (!Number.isFinite(serial) || serial < 0 || serial >= MAX_SERIAL + 1) return null;
  let days = Math.floor(serial);
  let secs = Math.round((serial - days) * 86_400);
  if (secs >= 86_400) {
    days += 1;
    secs -= 86_400;
  }
  // Excel's 29 February 1900, and the dates before it a day later than the true calendar.
  if (days === 60) return { y: 1900, m: 2, d: 29, secs };
  if (days === 0) return { y: 1900, m: 1, d: 0, secs };
  const t = new Date(EPOCH + (days < 60 ? days + 1 : days) * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), secs };
}

/** Today's serial by this device's calendar, with the time of day when `withTime`. */
export function nowSerial(withTime: boolean, now = new Date()): number {
  const day = serialOf(now.getFullYear(), now.getMonth() + 1, now.getDate()) ?? 0;
  if (!withTime) return day;
  return day + (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86_400;
}

/** The days in a month, February 1900 counted with 29 as Excel does. */
export function daysInMonth(y: number, m: number): number {
  if (y === 1900 && m === 2) return 29;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Monday to Sunday as 0 to 6 for a serial. */
export function weekdayOf(serial: number): number {
  // Serial 1 (1 January 1900) was a Sunday by Excel's count.
  return (((Math.floor(serial) + 5) % 7) + 7) % 7;
}

const DATE_TEXT = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Text that reads as a date, as a serial: `2027-01-31`, `2027/1/31`, either with `14:05` or
 * `14:05:30` after it. Year first only, so the reading is the same everywhere (1/2/2027 would be
 * January or February depending on where you are). Null for anything else, or a day that doesn't exist.
 */
export function dateFromText(s: string): { serial: number; time: boolean } | null {
  const m = DATE_TEXT.exec(s.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[3]), Number(m[4])];
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  const day = serialOf(y, mo, d);
  if (day === null) return null;
  if (m[5] === undefined) return { serial: day, time: false };
  const [h, mi, sec] = [Number(m[5]), Number(m[6]), Number(m[7] ?? 0)];
  if (h > 23 || mi > 59 || sec > 59) return null;
  return { serial: day + (h * 3600 + mi * 60 + sec) / 86_400, time: true };
}

const TIME_TEXT = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** Text that reads as a time of day (`14:05`, `9:30:15`), as the fraction of a day it is; null for anything else. */
export function timeFromText(s: string): { serial: number; seconds: boolean } | null {
  const m = TIME_TEXT.exec(s.trim());
  if (!m) return null;
  const [h, mi, sec] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  if (h > 23 || mi > 59 || sec > 59) return null;
  return { serial: (h * 3600 + mi * 60 + sec) / 86_400, seconds: m[3] !== undefined };
}

// ---- Date formats ----

type Token = { t: 'y' | 'm' | 'd' | 'h' | 'min' | 's'; n: number } | { t: 'ampm'; lower: boolean; short: boolean } | { t: 'lit'; s: string };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * A date or time format code read into its parts (`yyyy-mm-dd`, `d mmm yyyy`, `h:mm AM/PM`), or
 * null when it isn't one or holds what this app doesn't show (colours, conditions, elapsed time).
 * `m` after an hour or before seconds is minutes, as in Excel.
 */
export function parseDateFormat(code: string): Token[] | null {
  // A locale tag first ([$-409], [$-en-US]) changes nothing here.
  const src = code.replace(/^\[\$-[0-9A-Za-z-]+\]/, '');
  if (src.length === 0 || src.length > 40) return null;
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    const low = ch.toLowerCase();
    if ('ymdhs'.includes(low)) {
      let n = 1;
      while (src[i + n]?.toLowerCase() === low) n++;
      i += n;
      const t = low === 'y' ? 'y' : low === 'm' ? 'm' : low === 'd' ? 'd' : low === 'h' ? 'h' : 's';
      if ((t === 'y' && n !== 2 && n !== 4) || (t === 'm' && n > 5) || (t === 'd' && n > 4) || ((t === 'h' || t === 's') && n > 2)) return null;
      out.push({ t, n });
    } else if (/^am\/pm/i.test(src.slice(i)) || /^a\/p/i.test(src.slice(i))) {
      const short = /^a\/p/i.test(src.slice(i));
      out.push({ t: 'ampm', lower: ch === 'a', short });
      i += short ? 3 : 5;
    } else if (ch === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) return null;
      out.push({ t: 'lit', s: src.slice(i + 1, end) });
      i = end + 1;
    } else if (ch === '\\') {
      if (i + 1 >= src.length) return null;
      out.push({ t: 'lit', s: src[i + 1]! });
      i += 2;
    } else if (' -/.,:'.includes(ch)) {
      out.push({ t: 'lit', s: ch });
      i++;
    } else return null;
  }
  // `m` is minutes straight after an hour, or straight before seconds (separators between them aside).
  const fields = out.map((t, k) => ({ t, k })).filter(({ t }) => t.t !== 'lit');
  fields.forEach(({ t }, j) => {
    if (t.t !== 'm' || t.n > 2) return;
    if (fields[j - 1]?.t.t === 'h' || fields[j + 1]?.t.t === 's') (t as { t: string }).t = 'min';
  });
  return fields.some(({ t }) => t.t !== 'ampm') ? out : null;
}

/** Whether a date format shows a calendar day (year, month or day) and whether it shows a time; null when it isn't one. */
export function dateFields(code: string): { date: boolean; time: boolean } | null {
  const tokens = parseDateFormat(code);
  if (!tokens) return null;
  return { date: tokens.some((t) => t.t === 'y' || t.t === 'm' || t.t === 'd'), time: tokens.some((t) => t.t === 'h' || t.t === 'min' || t.t === 's') };
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');

/** A serial through a date format code, or null when the number isn't a date or the code isn't a date format. */
export function formatDate(serial: number, code: string): string | null {
  const tokens = parseDateFormat(code);
  if (!tokens) return null;
  const twelve = tokens.some((t) => t.t === 'ampm');
  // Seconds are rounded where they show, else minutes are (so 11:59:59.9 shows as 12:00 when seconds don't).
  const showsSeconds = tokens.some((t) => t.t === 's');
  const showsTime = tokens.some((t) => t.t === 'h' || t.t === 'min' || t.t === 's');
  // The serial at the precision shown, once, so the day, the weekday and the time all agree: a date
  // alone never rounds a late hour into the next day.
  const rounded = !Number.isFinite(serial) ? serial : !showsTime ? Math.floor(serial) : showsSeconds ? Math.round(serial * 86_400) / 86_400 : Math.round(serial * 1440) / 1440;
  const p = partsOf(rounded);
  if (!p) return null;
  const hours = Math.floor(p.secs / 3600);
  const minutes = Math.floor((p.secs % 3600) / 60);
  const seconds = p.secs % 60;
  const weekday = weekdayOf(rounded);
  let out = '';
  for (const t of tokens) {
    switch (t.t) {
      case 'lit':
        out += t.s;
        break;
      case 'y':
        out += t.n === 2 ? pad(p.y % 100, 2) : pad(p.y, 4);
        break;
      case 'm':
        out += t.n === 1 ? p.m : t.n === 2 ? pad(p.m, 2) : t.n === 3 ? MONTHS[p.m - 1]!.slice(0, 3) : t.n === 4 ? MONTHS[p.m - 1] : MONTHS[p.m - 1]![0];
        break;
      case 'd':
        out += t.n === 1 ? p.d : t.n === 2 ? pad(p.d, 2) : t.n === 3 ? DAYS[weekday]!.slice(0, 3) : DAYS[weekday];
        break;
      case 'h': {
        const h = twelve ? hours % 12 || 12 : hours;
        out += t.n === 2 ? pad(h, 2) : h;
        break;
      }
      case 'min':
        out += t.n === 2 ? pad(minutes, 2) : minutes;
        break;
      case 's':
        out += t.n === 2 ? pad(seconds, 2) : seconds;
        break;
      case 'ampm': {
        const s = hours < 12 ? (t.short ? 'A' : 'AM') : t.short ? 'P' : 'PM';
        out += t.lower ? s.toLowerCase() : s;
        break;
      }
    }
  }
  return out;
}

/** A date format code written the same way whatever the case it came in (`YYYY-MM-DD` → `yyyy-mm-dd`). */
export function canonicalDateFormat(code: string): string | null {
  const tokens = parseDateFormat(code);
  if (!tokens) return null;
  return tokens
    .map((t) => {
      if (t.t === 'lit') return ' -/.,:'.includes(t.s) && t.s.length === 1 ? t.s : t.s.length === 1 ? `\\${t.s}` : `"${t.s}"`;
      if (t.t === 'ampm') return t.short ? (t.lower ? 'a/p' : 'A/P') : t.lower ? 'am/pm' : 'AM/PM';
      return (t.t === 'min' ? 'm' : t.t).repeat(t.n);
    })
    .join('');
}
