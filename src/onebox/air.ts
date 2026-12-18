/**
 * Air quality from Open-Meteo's air-quality API (CAMS data, free, no key), part of the Weather
 * tool: "air quality in Delhi", "aqi london", "is the air bad today". Only the place's
 * coordinates are sent.
 */
import { getJSON } from './net';
import type { ToolAnswer } from './types';
import { deviceLocation, geocode } from './weather';

export interface AirIntent {
  kind: 'air';
  /** Place name, or null to use the device's location. */
  place: string | null;
}

const ASK = /\b(air quality|aqi|air pollution|pollution levels?|smog levels?|pm ?2\.?5|is the air (?:good|bad|ok|okay|safe|clean|healthy|polluted))\b/;

const HERE = new RegExp(
  String.raw`^(?:(?:what's|whats|what is|how's|hows|how is|check|show me|get me)\s+)?(?:the\s+)?(?:current\s+|local\s+)?` +
    String.raw`(?:air quality|aqi|air pollution|pollution levels?|smog levels?|pm ?2\.?5)(?: (?:here|like|near me|around me|where i am|outside|(?:in|at|near|around|for) my (?:area|location|place|neighbou?rhood)))*$` +
    String.raw`|^is the air (?:good|bad|ok|okay|safe|clean|healthy|polluted)(?: (?:here|outside))?$`,
);

// Matched with a leading "the" removed ("for the weekend" → "weekend"); the place itself keeps it ("The Hague").
const TIME =
  /^(?:winter|summer|spring|autumn|fall|(?:winter|summer)time|tomorrow|tonight|morning|evening|afternoon|future|weekend|(?:this|next) (?:week|weekend|month|year)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|january|february|march|april|may|june|july|august|september|october|november|december)$/;

export function detectAir(message: string): AirIntent | null {
  const s = message
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/’/g, "'");
  if (s.length > 120 || !ASK.test(s)) return null;
  // About air quality in general, not a reading ("what causes smog", "how is aqi calculated").
  if (/\b(why|cause|causes|causing|explain|calculated|definition|define|mean|means|what is an?|essay|poem|history|affects?|effects?|impacts?|harm|health|reduce|improve|prevent|how (?:does|do|can)|difference|vs|about|facts?|tips?)\b/.test(s)) return null;
  // Pollution of something other than the air.
  if (/\b(water|noise|light|soil|plastic|ocean|river|sea|marine|land|sound)\s+pollution\b/.test(s)) return null;
  const words = s
    // An activity is not a place ("is the air good for a run").
    // Only a whole phrase, at the end or before where/when, so "for Running Springs" keeps its place.
    .replace(/\b(?:for (?:a )?(?:run|walk|jog|bike ride|running|walking|jogging|cycling)|to (?:run|walk|jog|go out(?:side)?))(?=$| (?:in|at|near|around|here|outside|today|now|right now|currently|this (?:morning|afternoon|evening))\b)/g, ' ')
    .replace(/\b(today|right now|now|currently|this morning|this afternoon|this evening|outside)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Places may be postal codes too ("air quality in 98682"), which geocode understands.
  const after = /\b(?:in|at|for|near|around) ([\p{L}\p{N}][\p{L}\p{M}\p{N} .,'-]{1,60})$/u.exec(words);
  const before = /^(?:(?:what's|whats|what is|how's|hows|how is|check|show me|get me)\s+)?(?:the\s+)?([\p{L}\p{N}][\p{L}\p{M}\p{N} .,'-]{1,40}?) (?:air quality|aqi|air pollution|pollution levels?)(?: like)?$/u.exec(words);
  const lead = /^(?:air quality|aqi|air pollution) ([\p{L}\p{N}][\p{L}\p{M}\p{N} .,'-]{1,40})$/u.exec(words);
  // A reading here, even if a place pattern would also match ("show me air quality", "aqi at my location").
  if (HERE.test(words)) return { kind: 'air', place: null };
  let place = (after?.[1] ?? before?.[1] ?? lead?.[1] ?? '').replace(/\b(?:like|today)\b/g, '').replace(/\s+/g, ' ').replace(/[ ,.]+$/, '').trim();
  if (/^(?:here|my area|my location|me|outside|current|local|our|my)$/.test(place)) place = '';
  // A time, not a place: a forecast or a general question ("worse in winter", "for tomorrow"), for the model.
  if (TIME.test(place.replace(/^the /, ''))) return null;
  // No place, and not a plain request for a reading here: a question that merely mentions the air.
  return place ? { kind: 'air', place } : null;
}

/** US AQI bands (EPA). */
export function usBand(aqi: number): string {
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  if (aqi <= 200) return 'Unhealthy';
  if (aqi <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

/** European AQI bands (EEA). */
export function euBand(aqi: number): string {
  if (aqi <= 20) return 'Good';
  if (aqi <= 40) return 'Fair';
  if (aqi <= 60) return 'Moderate';
  if (aqi <= 80) return 'Poor';
  if (aqi <= 100) return 'Very poor';
  return 'Extremely poor';
}

/** What a band means for being outside, in a few words. */
function advice(usAqi: number): string {
  if (usAqi <= 50) return 'Fine for everyone to be outside.';
  if (usAqi <= 100) return 'Fine for most people; very sensitive people may want to take it easier outside.';
  if (usAqi <= 150) return 'People with heart or lung conditions, older adults and children should take it easier outside.';
  if (usAqi <= 200) return 'Everyone should cut down long or hard effort outside.';
  return 'Everyone should avoid long or hard effort outside.';
}

/** The US scale for a browser set to the US region in any language (en-US, es-US), where the EPA AQI is what's reported. */
function usesUsScale(): boolean {
  const lang = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  return /-US$/i.test(lang);
}

interface AirData {
  current?: {
    us_aqi?: number | null;
    european_aqi?: number | null;
    pm2_5?: number | null;
    pm10?: number | null;
    ozone?: number | null;
    nitrogen_dioxide?: number | null;
    uv_index?: number | null;
  };
}

export async function getAir(intent: AirIntent, us = usesUsScale()): Promise<ToolAnswer> {
  const place = intent.place ? await geocode(intent.place) : await deviceLocation();
  if (!place) {
    return {
      tool: 'weather',
      markdown: intent.place
        ? `I couldn't find a place called "${intent.place}". Try a city name, like "air quality in Lisbon".`
        : 'Which place? Try "air quality in Lisbon", or allow location access to use where you are.',
    };
  }
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'us_aqi,european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,uv_index',
    timezone: 'auto',
  });
  const data = await getJSON<AirData>(`https://air-quality-api.open-meteo.com/v1/air-quality?${params}`, 'Open-Meteo');
  return airAnswer(place.name, data, us);
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function airAnswer(placeName: string, data: AirData, us: boolean): ToolAnswer {
  const c = data.current ?? {};
  const usAqi = num(c.us_aqi) ? Math.round(c.us_aqi) : null;
  const euAqi = num(c.european_aqi) ? Math.round(c.european_aqi) : null;
  if (usAqi === null && euAqi === null) {
    return { tool: 'weather', markdown: `Open-Meteo has no air quality reading for ${placeName} right now.`, sources: [SOURCE] };
  }
  const main = us ? (usAqi !== null ? 'us' : 'eu') : euAqi !== null ? 'eu' : 'us';
  const headline = main === 'us' ? `${usAqi} · ${usBand(usAqi ?? 0)}` : `${euAqi} · ${euBand(euAqi ?? 0)}`;
  const rows = [
    usAqi !== null && { label: 'US AQI', value: `${usAqi} (${usBand(usAqi)})` },
    euAqi !== null && { label: 'European AQI', value: `${euAqi} (${euBand(euAqi)})` },
    num(c.pm2_5) && { label: 'PM2.5', value: `${Math.round(c.pm2_5)} µg/m³` },
    num(c.pm10) && { label: 'PM10', value: `${Math.round(c.pm10)} µg/m³` },
    num(c.ozone) && { label: 'Ozone', value: `${Math.round(c.ozone)} µg/m³` },
    num(c.nitrogen_dioxide) && { label: 'Nitrogen dioxide', value: `${Math.round(c.nitrogen_dioxide)} µg/m³` },
    num(c.uv_index) && { label: 'UV index', value: String(Math.round(c.uv_index)) },
  ].filter((r): r is { label: string; value: string } => !!r);
  // Advice follows the US scale, whose bands come with health guidance (EPA); none without it.
  const sub = usAqi !== null ? advice(usAqi) : undefined;
  const scale = main === 'us' ? 'US AQI' : 'European AQI';
  return {
    tool: 'weather',
    markdown: [`**Air quality in ${placeName}**: ${headline} (${scale}).`, sub ?? '', '', ...rows.map((r) => `- ${r.label}: ${r.value}`)]
      .filter((l, i, a) => l !== '' || a[i - 1] !== '')
      .join('\n'),
    card: { label: `Air quality · ${placeName}`, lead: scale, headline, ...(sub && { sub }), rows },
    sources: [SOURCE],
  };
}

const SOURCE = { title: 'Open-Meteo air quality (CAMS)', url: 'https://open-meteo.com/en/docs/air-quality-api' };
