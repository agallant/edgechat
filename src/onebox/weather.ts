import { getJSON } from './net';
import type { ToolAnswer } from './types';

/** Weather from Open-Meteo (free, no key): https://open-meteo.com */

export interface WeatherIntent {
  /** Place name, or null to use the device's location. */
  place: string | null;
  day: 'now' | 'today' | 'tomorrow' | 'week';
}

const WEATHER_WORDS =
  /\b(weather|forecast|temperature|temp|rain(?:ing|y)?|snow(?:ing|y)?|sunny|cloudy|humid(?:ity)?|windy?|umbrella|hot|cold|warm)\b/;
const TIME_WORDS = /\s*\b(today|tonight|tomorrow|this week(?:end)?|right now|now|currently|this morning|this afternoon|this evening|later|outside)\b\s*/g;

const TEMPERATURE_ASK =
  /^(?:(?:what|how)(?:'s| is| will)? )?(?:the )?(?:current )?(?:temp|temperature)(?: is it)?(?: (?:be|outside|today|tonight|tomorrow|now|right now|currently|this (?:morning|afternoon|evening|week(?:end)?)))*(?: (?:in|at|near|for) [a-z][a-z .,'-]{1,60})?(?: (?:today|tonight|tomorrow|now|right now|this week(?:end)?))?$/;

export function detectWeather(message: string): WeatherIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'");
  if (!WEATHER_WORDS.test(s) || s.length > 160) return null;
  // Questions that mention "hot"/"cold" etc. must still be about the weather somewhere.
  const weatherish =
    /\b(weather|forecast)\b/.test(s) ||
    // "temperature" alone isn't enough ("the temperature of the sun"): it must be a forecast-style ask.
    TEMPERATURE_ASK.test(s) ||
    /^(?:will|is|does|should|do)\b.*\b(rain|snow|sunny|cloudy|windy|umbrella|hot|cold|warm)\b/.test(s) ||
    /^how (?:hot|cold|warm) is it\b/.test(s);
  if (!weatherish) return null;
  // Questions about weather in general, not a forecast ("what causes rain?").
  if (/\b(why|cause|causes|explain|how does|how do|what is a|what are|write|poem|story|song|essay|joke)\b/.test(s)) return null;

  const day: WeatherIntent['day'] = /\btomorrow\b/.test(s) ? 'tomorrow' : /\bweek|weekend\b/.test(s) ? 'week' : /\btoday|tonight\b/.test(s) ? 'today' : 'now';
  const stripped = s
    .replace(TIME_WORDS, ' ')
    .replace(/^(?:(?:what|how|tell me|show me|give me|get me|check|is|will|whats|what's|how's|hows)(?:'s| is| will)?\s+)+(?:the\s+)?/, '')
    .replace(/\s+/g, ' ')
    .trim();
  let place: string | null;
  // A "(lat, lon)" suffix from an offered option is taken off first, so the name before it can be
  // any label the geocoder gave (accents, long region names), then put back for geocode().
  const pin = COORDS.exec(stripped);
  const words = pin ? stripped.slice(0, pin.index) : stripped;
  const suffix = pin ? ` (${pin[1]}, ${pin[2]})` : '';
  const after = /\b(?:in|at|for|near) (\p{L}[\p{L}\p{M} .,'-]{1,100})$/u.exec(words);
  if (after) place = after[1] ?? null;
  else {
    // "paris weather", "weather paris", "london forecast tomorrow"
    const before = /^(\p{L}[\p{L}\p{M} .,'-]{1,40}?) (?:weather|forecast)$/u.exec(words);
    const lead = /^(?:weather|forecast) (\p{L}[\p{L}\p{M} .,'-]{1,40})$/u.exec(words);
    place = before?.[1] ?? lead?.[1] ?? null;
  }
  if (place) {
    place = place.replace(/\b(the weather|weather|forecast|like|be|going to|gonna)\b/g, '').replace(/\s+/g, ' ').trim();
    place = place.replace(/^(the|my|our)\b\s*/, '').replace(/[ ,.]+$/, '');
    if (!place || /^(here|my area|my location|me|outside)$/.test(place)) place = null;
    else place += suffix;
  }
  // "what's the weather like?" with no place: use the device location.
  return { place, day };
}

interface GeoResult {
  results?: {
    name: string;
    latitude: number;
    longitude: number;
    country?: string;
    country_code?: string;
    admin1?: string;
    admin2?: string;
    timezone?: string;
  }[];
}

export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  timezone?: string;
}

const US_STATES: Record<string, string> = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut',
  de: 'delaware', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa',
  ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan',
  mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire',
  nj: 'new jersey', nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma',
  or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee',
  tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin',
  wy: 'wyoming', dc: 'district of columbia',
};

type GeoHit = NonNullable<GeoResult['results']>[number];

/** Whether a geocoding hit matches a qualifier such as "IL", "Illinois", "UK" or "France". */
function matchesQualifier(r: GeoHit, qualifier: string): boolean {
  const q = qualifier.toLowerCase().replace(/\./g, '').trim();
  const state = US_STATES[q];
  const fields = [r.admin1, r.admin2, r.country, r.country_code].filter(Boolean).map((f) => (f as string).toLowerCase());
  if (state && fields.includes(state)) return true;
  if (q === 'uk' && r.country_code?.toLowerCase() === 'gb') return true;
  if (q === 'usa' || q === 'us') return r.country_code?.toLowerCase() === 'us';
  return fields.some((f) => f === q || (q.length > 3 && f.startsWith(q)));
}

function placeLabel(r: GeoHit): string {
  return [r.name, r.admin1 && r.admin1 !== r.name ? r.admin1 : null, r.country].filter(Boolean).join(', ');
}

/** Labels for a list of different places, adding the county (or coordinates) where labels clash. */
function countyLabel(r: GeoHit): string {
  return [r.name, r.admin2, r.admin1, r.country].filter(Boolean).join(', ');
}

/** A coordinate at `digits` decimals, with no "-0.00": it parses back to 0 and must match it. */
function fixed(v: number, digits: number): string {
  const s = v.toFixed(digits);
  return Number(s) === 0 ? (0).toFixed(digits) : s;
}

function coordinateLabel(r: GeoHit, digits = 2): string {
  return `${placeLabel(r)} (${fixed(r.latitude, digits)}, ${fixed(r.longitude, digits)})`;
}

/** One hit per spot, keeping the first (Open-Meteo lists the best match first). */
function uniqueByCoords(hits: GeoHit[]): GeoHit[] {
  const byCoords = new Map<string, GeoHit>();
  for (const hit of hits) {
    const key = `${hit.latitude},${hit.longitude}`;
    if (!byCoords.has(key)) byCoords.set(key, hit);
  }
  return [...byCoords.values()];
}

const unique = (labels: string[], label: string) => labels.indexOf(label) === labels.lastIndexOf(label);

/**
 * Labels for places that share a name, each one something the user can type back as
 * "weather in <label>": the plain label when it is unique, else with the county, else with
 * the coordinates (when no county tells them apart).
 */
function distinctLabels(places: GeoHit[]): string[] {
  const base = places.map(placeLabel);
  const county = places.map((p) => (p.admin2 ? countyLabel(p) : coordinateLabel(p)));
  return places.map((p, i) => {
    if (unique(base, base[i] ?? '')) return base[i] ?? p.name;
    if (p.admin2 && unique(county, county[i] ?? '')) return county[i] ?? p.name;
    // Places within about a kilometre of each other need more digits to tell apart.
    const coarse = places.map((q) => coordinateLabel(q));
    return coordinateLabel(p, unique(coarse, coarse[i] ?? '') ? 2 : 4);
  });
}

export class AmbiguousPlace extends Error {
  constructor(
    readonly asked: string,
    readonly options: string[],
  ) {
    const list = options.slice(0, 4);
    const shown = list.length > 1 ? `${list.slice(0, -1).join('; ')} or ${list.at(-1)}` : (list[0] ?? '');
    super(`"${asked}" could be ${shown}${options.length > 4 ? ', among others' : ''}. Which one? Add the state or region, like "${list[0] ?? asked}".`);
  }
}

/** A trailing "(lat, lon)", as offered when only coordinates tell two places apart. */
const COORDS = /\s*\((-?\d{1,2}(?:\.\d+)?), ?(-?\d{1,3}(?:\.\d+)?)\)$/;

/**
 * Find a place by name. Without a qualifier, Open-Meteo's best match wins ("Paris"). With one
 * ("Springfield, IL"), the qualifier picks among the candidates: none matching means no answer,
 * and several different places matching throws AmbiguousPlace so the user can say which.
 */
export async function geocode(asked: string): Promise<Place | null> {
  const at = COORDS.exec(asked);
  const lat = at ? Number(at[1]) : NaN;
  const lon = at ? Number(at[2]) : NaN;
  // Compare at the precision the option was written with.
  const digits = Math.max(at?.[1]?.split('.')[1]?.length ?? 0, at?.[2]?.split('.')[1]?.length ?? 0);
  const pinned = Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const name = at ? asked.slice(0, at.index) : asked;
  const [query = name, ...rest] = name.split(',').map((p) => p.trim());
  const qualifiers = rest.filter(Boolean);
  const url = `https://geocoding-api.open-meteo.com/v1/search?count=${qualifiers.length || pinned ? 20 : 1}&language=en&format=json&name=${encodeURIComponent(query)}`;
  const data = await getJSON<GeoResult>(url, 'Open-Meteo');
  let r = data.results?.[0];
  if (pinned) {
    // The option named its spot: take the hit whose coordinates round to exactly what it says.
    const round = (v: number) => fixed(v, digits);
    const there = (data.results ?? []).filter(
      (hit) => round(hit.latitude) === round(lat) && round(hit.longitude) === round(lon) && qualifiers.every((q) => matchesQualifier(hit, q)),
    );
    // The same preference for the exact name as below, so a nearby "Springfield Gardens" can't
    // make a "Springfield" option ambiguous again.
    const exact = there.filter((hit) => hit.name.toLowerCase() === query.toLowerCase());
    const spots = uniqueByCoords(exact.length ? exact : there);
    if (spots.length > 1) throw new AmbiguousPlace(asked, distinctLabels(spots));
    r = spots[0];
  } else if (qualifiers.length) {
    // "Portland, OR, USA": every qualifier must match the same candidate.
    const matches = (data.results ?? []).filter((hit) => qualifiers.every((q) => matchesQualifier(hit, q)));
    // Prefer places with exactly the name asked for over fuzzy matches ("Springfield Gardens").
    const exact = matches.filter((hit) => hit.name.toLowerCase() === query.toLowerCase());
    const pool = exact.length ? exact : matches;
    // Distinct places are told apart by coordinates, not labels: two Springfields in one state
    // share a label. Duplicate hits for the same spot count once.
    const places = uniqueByCoords(pool);
    if (places.length > 1) throw new AmbiguousPlace(asked, distinctLabels(places));
    r = places[0];
  }
  if (!r) return null;
  return { name: placeLabel(r), latitude: r.latitude, longitude: r.longitude, timezone: r.timezone };
}

export function deviceLocation(): Promise<Place | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          name: 'your location',
          // Two decimals (~1 km) is plenty for a forecast and shares less.
          latitude: Math.round(pos.coords.latitude * 100) / 100,
          longitude: Math.round(pos.coords.longitude * 100) / 100,
        }),
      () => resolve(null),
      { maximumAge: 30 * 60 * 1000, timeout: 10000 },
    );
  });
}

interface Forecast {
  current: {
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    wind_speed_10m: number;
    weather_code: number;
  };
  current_units: { temperature_2m: string; wind_speed_10m: string };
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: (number | null)[];
  };
}

/** WMO weather codes as words. */
export function describeCode(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return code >= 66 ? 'Freezing rain' : code === 65 ? 'Heavy rain' : 'Rain';
  if (code >= 71 && code <= 77) return code === 75 ? 'Heavy snow' : 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code === 85 || code === 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Unknown';
}

function usesFahrenheit(): boolean {
  const lang = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  return /-(US|LR|MM|BS|BZ|KY|PW)$/i.test(lang);
}

export async function getWeather(intent: WeatherIntent): Promise<ToolAnswer> {
  const place = intent.place ? await geocode(intent.place) : await deviceLocation();
  if (!place) {
    return {
      tool: 'weather',
      markdown: intent.place
        ? `I couldn't find a place called "${intent.place}". Try a city name, like "weather in Lisbon".`
        : 'Which place? Try "weather in Lisbon", or allow location access to use where you are.',
    };
  }
  const f = usesFahrenheit();
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'auto',
    forecast_days: '7',
    temperature_unit: f ? 'fahrenheit' : 'celsius',
    wind_speed_unit: f ? 'mph' : 'kmh',
  });
  const data = await getJSON<Forecast>(`https://api.open-meteo.com/v1/forecast?${params}`, 'Open-Meteo');
  const t = (v: number) => `${Math.round(v)}°`;
  const c = data.current;
  const d = data.daily;
  const dayName = (i: number) =>
    i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(`${d.time[i]}T12:00`).toLocaleDateString(undefined, { weekday: 'long' });
  const dayLine = (i: number) => {
    const rain = d.precipitation_probability_max[i];
    return `${describeCode(d.weather_code[i] ?? -1)}, ${t(d.temperature_2m_max[i] ?? 0)} / ${t(d.temperature_2m_min[i] ?? 0)}${
      rain !== null && rain !== undefined ? `, ${rain}% chance of rain` : ''
    }`;
  };
  const unit = f ? '°F' : '°C';
  const days = intent.day === 'week' ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2];
  const focus = intent.day === 'tomorrow' ? 1 : 0;
  const rainLine = (i: number) => {
    const rain = d.precipitation_probability_max[i];
    return rain !== null && rain !== undefined ? ` · ${rain}% chance of rain` : '';
  };
  const tomorrow = intent.day === 'tomorrow';
  const lead = tomorrow ? 'Tomorrow' : 'Now';
  const headline = tomorrow
    ? `${t(d.temperature_2m_max[1] ?? 0)} / ${t(d.temperature_2m_min[1] ?? 0)}${unit.slice(1)} · ${describeCode(d.weather_code[1] ?? -1)}`
    : `${t(c.temperature_2m)}${unit.slice(1)} · ${describeCode(c.weather_code)}`;
  const sub = tomorrow
    ? `${rainLine(1).slice(3) || 'No rain forecast'} · now ${t(c.temperature_2m)}, ${describeCode(c.weather_code).toLowerCase()}`
    : `Feels like ${t(c.apparent_temperature)} · humidity ${c.relative_humidity_2m}% · wind ${Math.round(c.wind_speed_10m)} ${data.current_units.wind_speed_10m}`;
  const rows = days.filter((i) => d.time[i]).map((i) => ({ label: dayName(i), value: dayLine(i) }));
  const markdown = [
    `**Weather for ${place.name}** (${unit})`,
    '',
    `Now: ${t(c.temperature_2m)}, ${describeCode(c.weather_code).toLowerCase()}, feels like ${t(c.apparent_temperature)}.`,
    ...rows.map((r, i) => `- ${i === focus ? `**${r.label}**` : r.label}: ${r.value}`),
  ].join('\n');
  return {
    tool: 'weather',
    markdown,
    card: { label: `Weather · ${place.name} · ${unit}`, lead, headline, sub, rows },
    sources: [{ title: 'Open-Meteo', url: 'https://open-meteo.com/' }],
  };
}
