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
  if (places.length < 2 || places.length > 6 || places.some((p) => p.length > 40 || !/^[a-z][a-z .'-]*$/.test(p))) return null;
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
  } else if (hour > 24) return null;
  return hour * 60 + minute;
}

export interface Slot {
  /** UTC instants. */
  from: Date;
  to: Date;
}

const STEP = 15;

/**
 * Stretches of the coming day when it's within working hours in every zone, in 15-minute steps.
 * When there are none, the single slot that is least far outside anyone's hours, as `nearest`.
 */
export function findOverlap(zones: string[], start: number, end: number, now: Date): { slots: Slot[]; nearest: Slot | null } {
  const base = Math.floor(now.getTime() / (STEP * 60_000)) * STEP * 60_000;
  const slots: Slot[] = [];
  let best: { at: number; miss: number } | null = null;
  let open: number | null = null;
  for (let i = 0; i <= (24 * 60) / STEP; i++) {
    const t = base + i * STEP * 60_000;
    const misses = zones.map((z) => {
      const local = (((t / 60_000 + zoneOffset(z, new Date(t))) % 1440) + 1440) % 1440;
      // Minutes outside the day, measured the short way round the clock.
      if (local >= start && local + STEP <= end) return 0;
      const before = (start - local + 1440) % 1440;
      const after = (local + STEP - end + 1440) % 1440;
      return Math.min(before, after);
    });
    const ok = misses.every((v) => v === 0) && i < (24 * 60) / STEP;
    if (ok && open === null) open = t;
    if (!ok && open !== null) {
      slots.push({ from: new Date(open), to: new Date(t) });
      open = null;
    }
    const miss = Math.max(...misses);
    if (i < (24 * 60) / STEP && (!best || miss < best.miss)) best = { at: t, miss };
  }
  const nearest = slots.length || !best ? null : { from: new Date(best.at), to: new Date(best.at + 60 * 60_000) };
  return { slots, nearest };
}
