/**
 * Sun and moon, calculated on the device: the moon's phase on a date and the next full or new
 * moon (Meeus, Astronomical Algorithms, ch. 49: within a few minutes), and sunrise, sunset and
 * day length for a place (the sunrise equation: within a minute or two away from the poles).
 * Only finding where a named place is goes online, and only while Weather is on.
 */
import { parseDate } from './datetime';
import type { ToolAnswer } from './types';
import { deviceLocation, geocode, type Place } from './weather';

export type SkyIntent =
  | { kind: 'moon'; date: Date | null }
  | { kind: 'next-moon'; phase: 'full' | 'new' }
  | { kind: 'sun'; place: string | null; day: 'today' | 'tomorrow' | Date };

export function detectSky(message: string, today = new Date()): SkyIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'")
    .replace(/^(?:(?:what(?:'s| is| was| will be)|whats|tell me|show me|when(?:'s| is)|please)\s+)+/, '')
    .replace(/^the\s+/, '');
  if (s.length > 100) return null;
  let m = /^next (full|new) moon$|^(?:when|what day) (?:is|will be|will) the next (full|new) moon(?: be)?$/.exec(s);
  if (m) return { kind: 'next-moon', phase: (m[1] ?? m[2]) === 'new' ? 'new' : 'full' };
  m = /^(?:moon(?:'s)? phase|phase of the moon|moon phase)(?: (?:today|tonight|now|on (.+)|for (.+)))?$|^(?:how full is the moon|is it a full moon)(?: (?:today|tonight))?$/.exec(s);
  if (m) {
    const when = m[1] ?? m[2];
    if (!when) return { kind: 'moon', date: null };
    const date = parseDate(when, today);
    return date ? { kind: 'moon', date } : null;
  }
  // A place: any letters (accents too), optionally with the "(lat, lon)" suffix the geocoder
  // offers when several places share a name, so an offered option can be typed back.
  const place = String.raw`(\p{L}[\p{L}\p{M} .,'-]{1,100}?(?: \(-?\d{1,2}(?:\.\d+)?, ?-?\d{1,3}(?:\.\d+)?\))?)`;
  m = new RegExp(String.raw`^(?:(?:what )?time (?:is|of) )?(?:the )?(sunrise|sunset|sunrise and sunset|sunset and sunrise|day length|length of (?:the )?day|daylight hours|hours of daylight)(?: (?:in|at|for) ${place})?(?: (today|tonight|tomorrow|on .+))?$`, 'u').exec(s);
  m ??= new RegExp(String.raw`^(?:when|what time) (?:does|will) the sun (?:rise|set)(?: (?:in|at) ${place})?(?: (today|tonight|tomorrow|on .+))?$`, 'u').exec(s);
  if (m) {
    // The two patterns put the place and the day in different groups.
    const [place, when] = m.length === 4 ? [m[2], m[3]] : [m[1], m[2]];
    let day: 'today' | 'tomorrow' | Date = 'today';
    if (when === 'tomorrow') day = 'tomorrow';
    else if (when?.startsWith('on ')) {
      const date = parseDate(when.slice(3), today);
      if (!date) return null;
      day = date;
    }
    const p = place?.trim() ?? null;
    return { kind: 'sun', place: !p || /^(here|my location|me)$/.test(p) ? null : p, day };
  }
  return null;
}

// ---- Time ----

const DAY_MS = 86_400_000;
const J2000 = 2451545;

function julian(d: Date): number {
  return d.getTime() / DAY_MS + 2440587.5;
}

function fromJulian(jd: number): Date {
  return new Date((jd - 2440587.5) * DAY_MS);
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const sin = (deg: number) => Math.sin(rad(deg));

// ---- Moon ----

/** The instant of new moon (phase 0) or full moon (0.5) for lunation k (Meeus 49.1, main terms). */
export function moonPhaseTime(k: number): Date {
  const T = k / 1236.85;
  const jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T ** 2 - 0.00000015 * T ** 3 + 0.00000000073 * T ** 4;
  const E = 1 - 0.002516 * T - 0.0000074 * T ** 2;
  const M = 2.5534 + 29.1053567 * k - 0.0000014 * T ** 2 - 0.00000011 * T ** 3;
  const Mp = 201.5643 + 385.81693528 * k + 0.0107582 * T ** 2 + 0.00001238 * T ** 3 - 0.000000058 * T ** 4;
  const F = 160.7108 + 390.67050284 * k - 0.0016118 * T ** 2 - 0.00000227 * T ** 3 + 0.000000011 * T ** 4;
  const O = 124.7746 - 1.56375588 * k + 0.0020672 * T ** 2 + 0.00000215 * T ** 3;
  const full = Math.abs(k % 1) > 0.25;
  const c = full ? [-0.40614, 0.17302, 0.01614, 0.01043, 0.00734, -0.00515, 0.00209] : [-0.4072, 0.17241, 0.01608, 0.01039, 0.00739, -0.00514, 0.00208];
  const corr =
    (c[0] ?? 0) * sin(Mp) +
    (c[1] ?? 0) * E * sin(M) +
    (c[2] ?? 0) * sin(2 * Mp) +
    (c[3] ?? 0) * sin(2 * F) +
    (c[4] ?? 0) * E * sin(Mp - M) +
    (c[5] ?? 0) * E * sin(Mp + M) +
    (c[6] ?? 0) * E * E * sin(2 * M) -
    0.00111 * sin(Mp - 2 * F) -
    0.00057 * sin(Mp + 2 * F) +
    0.00056 * E * sin(2 * Mp + M) -
    0.00042 * sin(3 * Mp) +
    0.00042 * E * sin(M + 2 * F) +
    0.00038 * E * sin(M - 2 * F) -
    0.00024 * E * sin(2 * Mp - M) -
    0.00017 * sin(O);
  // JDE is Terrestrial Time, about 69 seconds ahead of UTC: well inside the answer's precision.
  return fromJulian(jde + corr);
}

/** The first new or full moon after `after`. */
export function nextMoon(phase: 'full' | 'new', after: Date): Date {
  const approx = (julian(after) - 2451550.09766) / 29.530588861;
  let k = Math.floor(approx) + (phase === 'full' ? 0.5 : 0) - 1;
  while (moonPhaseTime(k) <= after) k++;
  return moonPhaseTime(k);
}

export interface MoonState {
  /** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  age: number;
  /** Fraction of the disc lit, 0–1. */
  lit: number;
  name: string;
  emoji: string;
}

export function moonOn(at: Date): MoonState {
  const next = nextMoon('new', at);
  const k = Math.round((julian(next) - 2451550.09766) / 29.530588861);
  const prev = moonPhaseTime(k - 1);
  const age = (at.getTime() - prev.getTime()) / (next.getTime() - prev.getTime());
  const lit = (1 - Math.cos(2 * Math.PI * age)) / 2;
  const names: [number, string, string][] = [
    [0.0339, 'New moon', '🌑'],
    [0.2161, 'Waxing crescent', '🌒'],
    [0.2839, 'First quarter', '🌓'],
    [0.4661, 'Waxing gibbous', '🌔'],
    [0.5339, 'Full moon', '🌕'],
    [0.7161, 'Waning gibbous', '🌖'],
    [0.7839, 'Last quarter', '🌗'],
    [0.9661, 'Waning crescent', '🌘'],
    [1.01, 'New moon', '🌑'],
  ];
  const [, name, emoji] = names.find(([limit]) => age < limit) ?? [1, 'New moon', '🌑'];
  return { age, lit, name, emoji };
}

// ---- Sun ----

export type SunDay =
  | { kind: 'normal'; rise: Date; set: Date; noon: Date }
  | { kind: 'polar-night'; noon: Date }
  | { kind: 'midnight-sun'; noon: Date };

/** Noon UTC on y-m-d, keeping years 0–99 as they are (Date.UTC maps them to 1900–1999). */
function utcNoon(y: number, m: number, d: number): Date {
  const t = new Date(Date.UTC(2000, m, d, 12));
  t.setUTCFullYear(y, m, d);
  return t;
}

/**
 * Sunrise and sunset on calendar day y-m-d at latitude/longitude. With `civil`, the solar cycle is
 * the one whose noon falls on that date in its time zone (undefined: the device's), which can
 * differ from the longitude's guess where the civil day is far from solar time (Samoa: −172°,
 * but UTC+13).
 */
export function sunTimes(y: number, m: number, d: number, latitude: number, longitude: number, civil?: { zone: string | undefined }): SunDay {
  let n = Math.round(julian(utcNoon(y, m, d)) - J2000);
  let day = cycle(n, latitude, longitude);
  for (let tries = 0; civil && tries < 2; tries++) {
    const got = dateIn(civil.zone, day.noon);
    const off = Math.sign(got.y - y || got.m - m || got.d - d);
    if (!off) break;
    n -= off;
    day = cycle(n, latitude, longitude);
  }
  return day;
}

function cycle(n: number, latitude: number, longitude: number): SunDay {
  const jStar = n - longitude / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * sin(M) + 0.02 * sin(2 * M) + 0.0003 * sin(3 * M);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const transit = J2000 + jStar + 0.0053 * sin(M) - 0.0069 * sin(2 * lambda);
  const decl = Math.asin(sin(lambda) * sin(23.4397));
  const phi = rad(latitude);
  // -0.833°: the sun's upper edge on the horizon, with refraction.
  const cosW = (Math.sin(rad(-0.833)) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl));
  const noon = fromJulian(transit);
  if (cosW > 1) return { kind: 'polar-night', noon };
  if (cosW < -1) return { kind: 'midnight-sun', noon };
  const w = (Math.acos(cosW) * 180) / Math.PI / 360;
  return { kind: 'normal', rise: fromJulian(transit - w), set: fromJulian(transit + w), noon };
}

/** The calendar date it is at `at` in `zone`. */
function dateIn(zone: string | undefined, at: Date): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, era: 'short', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  // Intl counts years before 1 AD as 1 BC, 2 BC, …; astronomical years are 0, −1, ….
  const bc = /^B/i.test(parts.find((p) => p.type === 'era')?.value ?? '');
  return { y: bc ? 1 - get('year') : get('year'), m: get('month') - 1, d: get('day') };
}

// ---- Answers ----

/** 9 pm local time on a date, keeping years 0–99 as they are. */
function eveningOf(date: Date): Date {
  const t = new Date(2000, 0, 1, 21);
  t.setFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  return t;
}

const longDate = (d: Date, zone?: string) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: zone });

export async function answerSky(intent: SkyIntent, now: Date, lookup: boolean): Promise<ToolAnswer> {
  if (intent.kind === 'next-moon') {
    const at = nextMoon(intent.phase, now);
    const days = Math.ceil((at.getTime() - now.getTime()) / DAY_MS);
    const when = longDate(at);
    const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const name = intent.phase === 'full' ? 'full moon' : 'new moon';
    return {
      tool: 'sky',
      markdown: `The next ${name} is **${when}**, at ${time} (in ${days} day${days === 1 ? '' : 's'}).`,
      card: { label: `Next ${name} ${intent.phase === 'full' ? '🌕' : '🌑'}`, headline: when, sub: `${time} your time · in ${days} day${days === 1 ? '' : 's'}` },
    };
  }
  if (intent.kind === 'moon') {
    // A date asked for means that evening; otherwise right now.
    const at = intent.date ? eveningOf(intent.date) : now;
    const moon = moonOn(at);
    const lit = `${Math.round(moon.lit * 100)}% lit`;
    const when = intent.date ? longDate(intent.date) : 'now';
    return {
      tool: 'sky',
      markdown: `${moon.emoji} The moon ${intent.date ? `on ${when}` : 'is'}: **${moon.name}**, ${lit}.`,
      card: {
        label: 'Moon phase',
        lead: when,
        headline: `${moon.emoji} ${moon.name}`,
        sub: lit,
        rows: [
          { label: 'Next full moon', value: longDate(nextMoon('full', at)) },
          { label: 'Next new moon', value: longDate(nextMoon('new', at)) },
        ],
      },
    };
  }
  if (intent.place !== null && !lookup) {
    return { tool: 'sky', markdown: `Finding "${intent.place}" needs a lookup online. Turn on Weather in Settings to look places up.` };
  }
  const place: Place | null = intent.place === null ? await deviceLocation() : await geocode(intent.place);
  if (!place) {
    return {
      tool: 'sky',
      markdown: intent.place
        ? `I couldn't find a place called "${intent.place}".`
        : 'Which place? Try "sunset in Lisbon", or allow location access to use where you are.',
    };
  }
  const zone = place.timezone ?? (intent.place === null ? undefined : 'UTC');
  // Tomorrow is the next calendar date in the place, not 24 hours on (which skips or repeats a
  // date across a daylight-saving change).
  let { y, m, d } = intent.day instanceof Date ? { y: intent.day.getFullYear(), m: intent.day.getMonth(), d: intent.day.getDate() } : dateIn(zone, now);
  if (intent.day === 'tomorrow') {
    const next = utcNoon(y, m, d + 1);
    [y, m, d] = [next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate()];
  }
  const day = sunTimes(y, m, d, place.latitude, place.longitude, { zone });
  const when = utcNoon(y, m, d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  const time = (t: Date) => t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: zone });
  if (day.kind !== 'normal') {
    const headline = day.kind === 'polar-night' ? 'The sun doesn’t rise' : 'The sun doesn’t set';
    return {
      tool: 'sky',
      markdown: `${headline} in ${place.name} on ${when} (${day.kind === 'polar-night' ? 'polar night' : 'midnight sun'}).`,
      card: { label: `Sun · ${place.name}`, lead: when, headline, sub: day.kind === 'polar-night' ? 'polar night' : 'midnight sun' },
    };
  }
  const length = (day.set.getTime() - day.rise.getTime()) / 60_000;
  const total = Math.round(length);
  const hours = `${Math.floor(total / 60)} h ${total % 60} min`;
  return {
    tool: 'sky',
    markdown: `In ${place.name} on ${when}: sunrise **${time(day.rise)}**, sunset **${time(day.set)}** (${hours} of daylight).`,
    card: {
      label: `Sun · ${place.name}`,
      lead: when,
      headline: `☀️ ${time(day.rise)} – ${time(day.set)}`,
      sub: `${hours} of daylight · local time`,
      rows: [{ label: 'Solar noon', value: time(day.noon) }],
    },
  };
}
