/**
 * Recent earthquakes from the USGS (free, no key): "recent earthquakes", "earthquakes today",
 * "earthquakes near Tokyo", "was there an earthquake in California". Worldwide, the strongest of
 * the past days; near a place, everything felt-sized within a few hundred kilometres over the past
 * month. A place name is found on Open-Meteo (as for Weather), and only its coordinates go to the
 * USGS.
 */
import { getJSON } from './net';
import type { ToolAnswer } from './types';
import { geocode } from './weather';

export interface QuakeIntent {
  /** Place name, or null for the whole world. */
  place: string | null;
  /** How far back: today, the past week or month as asked, or else the last week (worldwide) / month (near a place). */
  span: 'day' | 'week' | 'month' | 'recent';
}

const ASK = /\b(earthquakes?|quakes?|tremors?|seismic activity)\b/;

export function detectQuakes(message: string): QuakeIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ');
  if (s.length > 120 || !ASK.test(s)) return null;
  // About earthquakes in general, history, or preparedness: for the model or Wikipedia.
  if (/\b(why|cause|causes|caused|explain|how (?:do|does|are|is|to|can)|what (?:is|are) (?:an? )?(?:earthquake|quake|tremor)s?$|biggest|largest|worst|deadliest|strongest ever|history|historic|(?:17|18|19|20)\d\d|great|prepare|preparedness|survive|safety|kit|insurance|predict|poem|story|essay|song|richter scale|magnitude scale|measure)\b/.test(s)) {
    return null;
  }
  const span: QuakeIntent['span'] = /\b(today|right now|just now|this morning|tonight|last night|past (?:24 hours|day)|in the last (?:24 hours|day))\b/.test(s)
    ? 'day'
    : /\b(?:this|past|last) week\b/.test(s)
      ? 'week'
      : /\b(?:this|past|last) month\b/.test(s)
        ? 'month'
        : 'recent';
  const words = s
    .replace(/\b(today|right now|just now|this morning|tonight|last night|recently|lately|this week|this month|(?:in the )?(?:past|last) (?:24 hours|day|week|month|few days))\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Must read as a request for recent events: a list, "any", "latest", "was there".
  const asks =
    /^(?:(?:show|list|show me|give me|get me|find|check|what are|what were|where (?:are|were|was)(?: the)?|any|are there(?: any)?|were there(?: any)?|was there(?: an?| any)?|has there been(?: an?| any)?|have there been(?: any)?|is there(?: an?| any)?|did (?:an? )?)\s+)?(?:the\s+)?(?:recent|latest|last|new|current|live|today's)?\s*(?:big |major |strong |large )?(?:earthquakes?|quakes?|tremors?|seismic activity)\b/.test(
      words,
    );
  if (!asks) return null;
  const after = /\b(?:in|near|around|at|close to|by) (?:the )?([\p{L}][\p{L}\p{M}\p{N} .,'-]{1,60})$/u.exec(words);
  let place = (after?.[1] ?? '').replace(/\b(?:hit|happen|occur|strike)$/, '').replace(/[ ,.]+$/, '').trim();
  if (/^(?:the world|world|the area|my area|here|me|my location)$/.test(place)) place = '';
  // Anything else left after the ask ("earthquake insurance quote") isn't a request for events.
  const rest = words
    .replace(after?.[0] ?? '', '')
    .replace(/^.*?\b(?:earthquakes?|quakes?|tremors?|seismic activity)\b/, '')
    .replace(/\b(?:hit|happen|happened|occur|occurred|strike|struck|today|now|nearby|near me|around here|worldwide|in the world|around the world)\b/g, '')
    .trim();
  if (rest) return null;
  return { place: place || null, span };
}

interface Feature {
  id: string;
  properties: { mag: number | null; place: string | null; time: number; url: string; tsunami?: number; felt?: number | null; alert?: string | null; title?: string };
  geometry?: { coordinates?: number[] };
}

const BASE = 'https://earthquake.usgs.gov/fdsnws/event/1';
const SHOWN = 8;

export async function getQuakes(intent: QuakeIntent, lookup: boolean, now = new Date()): Promise<ToolAnswer> {
  const days = { day: 1, week: 7, month: 30, recent: intent.place ? 30 : 7 }[intent.span];
  const params = new URLSearchParams({
    format: 'geojson',
    starttime: new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 19),
  });
  let where = 'worldwide';
  if (intent.place) {
    if (!lookup) {
      return { tool: 'quakes', markdown: `Finding "${intent.place}" needs Weather's place search. Turn on Weather in Settings, or ask for "recent earthquakes" worldwide.` };
    }
    const place = await geocode(intent.place);
    if (!place) return { tool: 'quakes', markdown: `I couldn't find a place called "${intent.place}". Try a city or region, like "earthquakes near Tokyo".` };
    params.set('latitude', String(place.latitude));
    params.set('longitude', String(place.longitude));
    params.set('maxradiuskm', '300');
    params.set('minmagnitude', '2.5');
    where = `within 300 km of ${place.name}`;
  } else params.set('minmagnitude', '4.5');
  // The latest few, the strongest and how many: three small answers rather than one long list.
  const q = (path: string, extra: Record<string, string>) => `${BASE}/${path}?${new URLSearchParams({ ...Object.fromEntries(params), ...extra })}`;
  const [latest, strongest, count] = await Promise.all([
    getJSON<{ features?: Feature[] }>(q('query', { orderby: 'time', limit: String(SHOWN) }), 'USGS'),
    getJSON<{ features?: Feature[] }>(q('query', { orderby: 'magnitude', limit: '1' }), 'USGS'),
    getJSON<{ count?: number }>(q('count', {}), 'USGS'),
  ]);
  const list = latest.features ?? [];
  return quakeAnswer(list, where, days, now, strongest.features?.[0], count.count ?? list.length);
}

/** "3 h ago", "yesterday", "5 days ago". */
export function ago(t: number, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - t) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

const mag = (m: number | null) => (m === null ? 'M ?' : `M ${m.toFixed(1)}`);

export function quakeAnswer(features: Feature[], where: string, days: number, now = new Date(), top?: Feature, total = features.length): ToolAnswer {
  const period = days === 1 ? 'the past 24 hours' : `the past ${days} days`;
  const list = features.filter((f) => f.properties && typeof f.properties.time === 'number');
  const minimum = where === 'worldwide' ? 'magnitude 4.5 or more' : 'magnitude 2.5 or more';
  if (!list.length) {
    return {
      tool: 'quakes',
      markdown: `No earthquakes of ${minimum} ${where} in ${period}, according to the USGS.`,
      card: { label: `Earthquakes · ${where}`, lead: period, headline: 'None recorded', sub: minimum },
      sources: [SOURCE],
    };
  }
  const strongest = top ?? list.reduce((a, b) => ((b.properties.mag ?? -9) > (a.properties.mag ?? -9) ? b : a));
  const shown = list.slice(0, SHOWN);
  const line = (f: Feature) =>
    `${mag(f.properties.mag)} · ${f.properties.place ?? 'unknown place'}${f.properties.tsunami ? ' · large ocean quake: see tsunami.gov for any warnings' : ''}`;
  return {
    tool: 'quakes',
    markdown: [
      `**${total} earthquake${total === 1 ? '' : 's'} of ${minimum}** ${where} in ${period}. Strongest: ${line(strongest)}, ${ago(strongest.properties.time, now)}.`,
      '',
      ...(total > shown.length ? [`The latest ${shown.length}:`, ''] : []),
      ...shown.map((f) => `- ${ago(f.properties.time, now)}: ${line(f)}`),
    ].join('\n'),
    card: {
      label: `Earthquakes · ${where}`,
      lead: `${period} · ${minimum}`,
      headline: `${total} · strongest ${mag(strongest.properties.mag)}`,
      sub: strongest.properties.place ?? undefined,
      ...(total > shown.length && { note: `The latest ${shown.length} of ${total}.` }),
      rows: shown.map((f) => ({ label: ago(f.properties.time, now), value: line(f) })),
    },
    sources: [
      SOURCE,
      ...(strongest.properties.url ? [{ title: `${mag(strongest.properties.mag)} event page — USGS`, url: strongest.properties.url }] : []),
      ...(list.some((f) => f.properties.tsunami) ? [TSUNAMI] : []),
    ],
  };
}

const SOURCE = { title: 'USGS earthquake catalog', url: 'https://earthquake.usgs.gov/earthquakes/map/' };
/** The USGS flags large ocean quakes; whether a tsunami warning was issued is NOAA's to say. */
const TSUNAMI = { title: 'Tsunami warnings — NOAA', url: 'https://www.tsunami.gov/' };
