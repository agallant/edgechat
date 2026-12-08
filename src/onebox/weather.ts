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

export function detectWeather(message: string): WeatherIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'");
  if (!WEATHER_WORDS.test(s) || s.length > 120) return null;
  // Questions that mention "hot"/"cold" etc. must still be about the weather somewhere.
  const weatherish =
    /\b(weather|forecast|temperature|temp)\b/.test(s) ||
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
  const after = /\b(?:in|at|for|near) ([a-z][a-z .,'-]{1,60})$/.exec(stripped);
  if (after) place = after[1] ?? null;
  else {
    // "paris weather", "weather paris", "london forecast tomorrow"
    const before = /^([a-z][a-z .,'-]{1,40}?) (?:weather|forecast)$/.exec(stripped);
    const lead = /^(?:weather|forecast) ([a-z][a-z .,'-]{1,40})$/.exec(stripped);
    place = before?.[1] ?? lead?.[1] ?? null;
  }
  if (place) {
    place = place.replace(/\b(the weather|weather|forecast|like|be|going to|gonna)\b/g, '').replace(/\s+/g, ' ').trim();
    place = place.replace(/^(the|my|our)\b\s*/, '').replace(/[ ,.]+$/, '');
    if (!place || /^(here|my area|my location|me|outside)$/.test(place)) place = null;
  }
  // "what's the weather like?" with no place: use the device location.
  return { place, day };
}

interface GeoResult {
  results?: { name: string; latitude: number; longitude: number; country?: string; admin1?: string; timezone?: string }[];
}

export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  timezone?: string;
}

export async function geocode(name: string): Promise<Place | null> {
  // "springfield, il" -> search "springfield"; Open-Meteo matches on the name only.
  const query = name.split(',')[0]?.trim() ?? name;
  const url = `https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(query)}`;
  const data = await getJSON<GeoResult>(url, 'Open-Meteo');
  const r = data.results?.[0];
  if (!r) return null;
  const label = [r.name, r.admin1 && r.admin1 !== r.name ? r.admin1 : null, r.country].filter(Boolean).join(', ');
  return { name: label, latitude: r.latitude, longitude: r.longitude, timezone: r.timezone };
}

function deviceLocation(): Promise<Place | null> {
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
    ? `${t(d.temperature_2m_max[1] ?? 0)} / ${t(d.temperature_2m_min[1] ?? 0)} · ${describeCode(d.weather_code[1] ?? -1)}`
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
    card: { label: `Weather · ${place.name}`, lead, headline, sub, rows },
    sources: [{ title: 'Open-Meteo', url: 'https://open-meteo.com/' }],
  };
}
