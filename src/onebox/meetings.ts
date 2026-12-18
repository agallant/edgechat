/**
 * When several places' working hours overlap: "meeting time for London, New York and Tokyo",
 * "when can Berlin and Sydney meet", "overlap between 8am-6pm Paris and Chicago". Worked out
 * on the device for today's offsets, summer time included.
 */
import { zoneOffset } from './datetime';

export interface MeetingIntent {
  kind: 'meeting';
  places: string[];
  /** Working hours, in minutes after local midnight. */
  start: number;
  end: number;
}

const HOURS = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;

export function detectMeeting(s: string): MeetingIntent | null {
  // s arrives lower-cased and trimmed, without a trailing "?".
  const m = new RegExp(
    String.raw`^(?:(?:best |good )?(?:meeting|call) times? (?:for|between|across)|(?:working[- ]hours? |work hours? |business hours? )?overlap (?:of|between|for)|when can (?:we )?(?:meet|call) (?:across|between|in)?|when (?:can|could) )\s*(?:${HOURS}\s+(?:in\s+)?)?(.+?)(?: (?:meet|have a (?:meeting|call)|all meet))?(?: working hours| business hours| office hours)?$`,
  ).exec(s);
  if (!m) return null;
  const places = (m[7] ?? '')
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/)
    .map((p) => p.trim().replace(/^the /, ''))
    .filter(Boolean);
  if (places.length < 2 || places.length > 6 || places.some((p) => p.length > 40 || !/^\p{L}[\p{L}\p{M} .'-]*$/u.test(p))) return null;
  let start = 9 * 60;
  let end = 17 * 60;
  if (m[1]) {
    const b = clock(m[4], m[5], m[6]);
    // "9-5pm" and "10 to 4pm": a start without am/pm takes the end's, unless that puts it after the end.
    let a = clock(m[1], m[2], m[3] ?? m[6]);
    if (!m[3] && m[6] && a !== null && b !== null && a >= b) a = clock(m[1], m[2], 'am');
    if (a === null || b === null || b <= a) return null;
    start = a;
    end = b;
  }
  return { kind: 'meeting', places, start, end };
}

function clock(h?: string, min?: string, ampm?: string): number | null {
  let hour = Number(h);
  const minute = Number(min ?? 0);
  if (minute > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ampm === 'pm' ? 12 : 0);
  } else if (hour > 24 || (hour === 24 && minute > 0)) return null;
  return hour * 60 + minute;
}

export interface Slot {
  /** UTC instants. */
  from: Date;
  to: Date;
}

const STEP = 15;

const DAY = (24 * 60) / STEP;
const HOUR = 60 / STEP;

/**
 * Stretches of the coming day when it's within working hours in every zone, in 15-minute steps.
 * When there are none, the single hour that is least far outside anyone's hours, as `nearest`.
 */
export function findOverlap(zones: string[], start: number, end: number, now: Date): { slots: Slot[]; nearest: Slot | null } {
  // Start at the next quarter-hour, so no suggested slot has already begun.
  const base = Math.ceil(now.getTime() / (STEP * 60_000)) * STEP * 60_000;
  const slots: Slot[] = [];
  // For each step: whether it lies within everyone's hours, and how far outside the worst zone is.
  const inside: boolean[] = [];
  const miss: number[] = [];
  for (let i = 0; i < DAY + HOUR; i++) {
    const t = base + i * STEP * 60_000;
    let all = true;
    let worst = 0;
    for (const z of zones) {
      const local = (((t / 60_000 + zoneOffset(z, new Date(t))) % 1440) + 1440) % 1440;
      if (local >= start && local + STEP <= end) continue;
      all = false;
      // Minutes outside the day, measured the short way round the clock; at least 1 when outside.
      const before = (start - local + 1440) % 1440;
      const after = (local + STEP - end + 1440) % 1440;
      worst = Math.max(worst, Math.max(1, Math.min(before, after)));
    }
    inside.push(all);
    miss.push(worst);
  }
  let open: number | null = null;
  for (let i = 0; i <= DAY; i++) {
    const t = base + i * STEP * 60_000;
    const ok = i < DAY && inside[i]!;
    if (ok && open === null) open = t;
    if (!ok && open !== null) {
      slots.push({ from: new Date(open), to: new Date(t) });
      open = null;
    }
  }
  if (slots.length) return { slots, nearest: null };
  // The fallback is a whole hour, so rank whole hours: each by its worst quarter.
  let best: { at: number; miss: number } | null = null;
  for (let i = 0; i < DAY; i++) {
    const m = Math.max(...miss.slice(i, i + HOUR));
    if (!best || m < best.miss) best = { at: base + i * STEP * 60_000, miss: m };
  }
  return { slots, nearest: best ? { from: new Date(best.at), to: new Date(best.at + 60 * 60_000) } : null };
}

/**
 * A meeting's local date and times in a zone, in the device's locale: "Wed, Dec 9, 2:00 PM – 5:00 PM".
 * The date matters because places across the date line meet on different days. The end gets its
 * own date only when it falls on another day.
 */
export function meetingRange(zone: string | undefined, from: Date, to: Date): string {
  const day = new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  // The end is exclusive, so a meeting ending at midnight still belongs to the day it started.
  const last = new Date(to.getTime() - 60_000);
  const sameDay = day.format(from) === day.format(last);
  return `${day.format(from)}, ${time.format(from)} – ${sameDay ? '' : `${day.format(to)}, `}${time.format(to)}`;
}
