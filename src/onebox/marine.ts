/**
 * Sea conditions from Open-Meteo's marine API (free, no key), part of the Weather tool: "waves in
 * Biarritz", "surf forecast Bondi", "sea temperature in Nice", "swell at Ericeira tomorrow". Only
 * the place's coordinates are sent. Tides aren't in the data, so tide questions go to the model.
 */
import { getJSON } from './net';
import type { ToolAnswer } from './types';
import { deviceLocation, geocode, usesFahrenheit } from './weather';

export interface MarineIntent {
  kind: 'marine';
  /** Place name, or null to use the device's location. */
  place: string | null;
  day: 'now' | 'tomorrow';
}

const ASK = /\b(waves?|wave height|surf|surfing conditions|swells?|sea (?:temperature|temp|conditions|state|forecast)|(?:sea|ocean) water temperature|water temperature|ocean temperature|marine (?:forecast|weather|conditions))\b/;

export function detectMarine(message: string): MarineIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ');
  if (s.length > 120 || !ASK.test(s)) return null;
  // About the sea in general, or something else that has waves ("radio waves", "how do waves form").
  if (/\b(why|cause|causes|explain|how (?:do|does)|what (?:is|are) (?:a |the )?(?:wave|swell|surf)s?$|form|poem|story|essay|song|history|learn|lesson|board|wetsuit|tides?|radio|sound|light|micro|brain|(?:gravitational|seismic|electromagnetic|shock|ultrasonic|alpha|beta|gamma|theta|delta|sine|square|standing|transverse|longitudinal) waves?|heat ?wave|new wave|mexican wave|crime|of (?:immigration|layoffs|covid|protests))\b/.test(s)) {
    return null;
  }
  // "what are gravitational waves?": a kind of wave, defined, isn't a place's waves.
  if (/^what (?:is|are) (?:an? |the )?[\p{L}-]+ (?:waves?|swells?)$/u.test(s)) return null;
  // "water temperature" needs a sea word or a forecast-style ask, not "water temperature for tea".
  if (/water temperature/.test(s) && !/\b(sea|ocean|beach|coast|surf)\b/.test(s) && !/^(?:what(?:'s| is) the |how (?:warm|cold) is the )?water temperature (?:in|at|near|off) /.test(s)) return null;
  const day: MarineIntent['day'] = /\btomorrow\b/.test(s) ? 'tomorrow' : 'now';
  const words = s
    .replace(/\b(today|tomorrow|right now|now|currently|this (?:morning|afternoon|evening)|like)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const after = /\b(?:in|at|for|near|off|around) (?:the )?([\p{L}\p{N}][\p{L}\p{M}\p{N} .,'-]{1,60})$/u.exec(words);
  const before = /^(?:(?:what(?:'s| is| are)|how(?:'s| is| are)|check|show me|get me)\s+)?(?:the\s+)?([\p{L}][\p{L}\p{M} .,'-]{1,40}?) (?:surf|waves|swell|sea temperature|surf forecast|surf report)(?: forecast| report| conditions)?$/u.exec(words);
  const lead = /^(?:surf|waves|swell|sea temperature)(?: forecast| report)? ([\p{L}][\p{L}\p{M} .,'-]{1,40})$/u.exec(words);
  let place = (after?.[1] ?? before?.[1] ?? lead?.[1] ?? '').replace(/[ ,.]+$/, '').trim();
  if (/^(?:forecast|report|conditions|here|my area|my location|me|the beach|the sea|the ocean|the coast|beach|sea|ocean|coast|what|how|the|good|big|any|high)$/.test(place)) place = '';
  // A plain ask for conditions here.
  // A plain ask for conditions here: a forecast word alone ("surf forecast"), or a question ("how are the waves").
  const where = String.raw`(?: (?:here|near me|at the beach|at my beach))?$`;
  const ask = String.raw`(?:what(?:'s| is| are)|how(?:'s| is| are)|check|show me|get me)`;
  const here =
    new RegExp(String.raw`^(?:${ask}\s+)?(?:the\s+)?(?:sea temperature|sea conditions|surf forecast|surf report|marine forecast|wave height|swell forecast|wave forecast)${where}`).test(words) ||
    new RegExp(String.raw`^${ask}\s+(?:the\s+)?(?:surf|waves|swell)${where}`).test(words);
  if (!place && !here) return null;
  // The ask must be outside the place's name: "weather in Surf City" is for the forecast.
  if (place && !ASK.test(words.replace(place, ' '))) return null;
  // "show me waves", "check surf": the words before the ask are a request, not a place.
  return { kind: 'marine', place: here ? null : place, day };
}

interface MarineData {
  current?: Record<string, number | null | string>;
  daily?: { time: string[]; wave_height_max?: (number | null)[]; wave_period_max?: (number | null)[]; wave_direction_dominant?: (number | null)[] };
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
/** Where waves come from, as a compass point ("from the WNW"). */
export const compass = (deg: number) => POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16] ?? 'N';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** How big, in words, for a headline: surfers and swimmers read heights differently, so plainly. */
export function seaState(h: number): string {
  if (h < 0.1) return 'Calm';
  if (h < 0.5) return 'Smooth';
  if (h < 1.25) return 'Slight';
  if (h < 2.5) return 'Moderate';
  if (h < 4) return 'Rough';
  if (h < 6) return 'Very rough';
  return 'High';
}

export async function getMarine(intent: MarineIntent, f = usesFahrenheit()): Promise<ToolAnswer> {
  const place = intent.place ? await geocode(intent.place) : await deviceLocation();
  if (!place) {
    return {
      tool: 'weather',
      markdown: intent.place
        ? `I couldn't find a place called "${intent.place}". Try a coastal town, like "waves in Biarritz".`
        : 'Which beach? Try "waves in Biarritz", or allow location access to use where you are.',
    };
  }
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_period,swell_wave_direction,sea_surface_temperature',
    daily: 'wave_height_max,wave_period_max,wave_direction_dominant',
    timezone: 'auto',
    forecast_days: '3',
    cell_selection: 'sea',
    ...(f && { length_unit: 'imperial', temperature_unit: 'fahrenheit' }),
  });
  const data = await getJSON<MarineData>(`https://marine-api.open-meteo.com/v1/marine?${params}`, 'Open-Meteo');
  return marineAnswer(place.name, intent.day, data, f);
}

export function marineAnswer(placeName: string, day: MarineIntent['day'], data: MarineData, f: boolean): ToolAnswer {
  const c = data.current ?? {};
  const d = data.daily;
  const unit = f ? 'ft' : 'm';
  const metres = (v: number) => (f ? v / 3.28084 : v);
  const h = (v: number) => `${v.toLocaleString('en', { maximumFractionDigits: 1 })} ${unit}`;
  const deg = f ? '°F' : '°C';
  if (!num(c.wave_height) && !num(c.sea_surface_temperature)) {
    return {
      tool: 'weather',
      markdown: `Open-Meteo has no sea forecast for ${placeName}: it may be too far from the open sea. Try a town on the coast.`,
      sources: [SOURCE],
    };
  }
  const rows: { label: string; value: string }[] = [];
  let headline: string;
  let lead: string;
  if (day === 'tomorrow' && d && num(d.wave_height_max?.[1])) {
    const max = d.wave_height_max[1];
    lead = 'Tomorrow';
    headline = `Waves up to ${h(max)} · ${seaState(metres(max))}`;
    if (num(d.wave_period_max?.[1])) rows.push({ label: 'Longest period', value: `${Math.round(d.wave_period_max[1])} s` });
    if (num(d.wave_direction_dominant?.[1])) rows.push({ label: 'From', value: compass(d.wave_direction_dominant[1]) });
  } else {
    lead = 'Now';
    // Asked for tomorrow, but there's no forecast for it: say so rather than answer a different question silently.
    if (day === 'tomorrow') rows.push({ label: 'Tomorrow', value: 'no forecast yet; showing current conditions' });
    headline = num(c.wave_height) ? `${h(c.wave_height)} waves · ${seaState(metres(c.wave_height))}` : `Sea ${Math.round(c.sea_surface_temperature as number)}${deg}`;
    if (num(c.wave_period)) rows.push({ label: 'Wave period', value: `${Math.round(c.wave_period)} s${num(c.wave_direction) ? `, from the ${compass(c.wave_direction)}` : ''}` });
    if (num(c.swell_wave_height) && c.swell_wave_height > 0)
      rows.push({
        label: 'Swell',
        value: `${h(c.swell_wave_height)}${num(c.swell_wave_period) ? ` at ${Math.round(c.swell_wave_period)} s` : ''}${num(c.swell_wave_direction) ? `, from the ${compass(c.swell_wave_direction)}` : ''}`,
      });
  }
  if (num(c.sea_surface_temperature) && !headline.startsWith('Sea ')) rows.push({ label: lead === 'Tomorrow' ? 'Sea temperature now' : 'Sea temperature', value: `${Math.round(c.sea_surface_temperature)}${deg}` });
  // The next days' biggest waves, for planning.
  if (d?.time?.length) {
    d.time.forEach((t, i) => {
      const max = d.wave_height_max?.[i];
      if (i === 0 || (day === 'tomorrow' && i === 1) || !num(max)) return;
      const name = i === 1 ? 'Tomorrow' : new Date(`${t}T12:00`).toLocaleDateString(undefined, { weekday: 'long' });
      rows.push({ label: name, value: `up to ${h(max)}` });
    });
  }
  return {
    tool: 'weather',
    markdown: [`**Sea at ${placeName}** (${lead.toLowerCase()}): ${headline}.`, '', ...rows.map((r) => `- ${r.label}: ${r.value}`)].join('\n'),
    card: { label: `Sea · ${placeName}`, lead, headline, rows, note: 'Open-sea model data: conditions at a particular beach can differ. No tides.' },
    sources: [SOURCE],
  };
}

const SOURCE = { title: 'Open-Meteo marine forecast', url: 'https://open-meteo.com/en/docs/marine-weather-api' };
