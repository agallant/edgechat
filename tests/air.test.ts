import { afterEach, describe, expect, it, vi } from 'vitest';
import { airAnswer, detectAir, euBand, getAir, usBand } from '../src/onebox/air';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';

function mockFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    calls.push(input);
    const key = Object.keys(routes).find((k) => input.includes(k));
    if (!key) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const GEO = { results: [{ name: 'Delhi', latitude: 28.65, longitude: 77.23, country: 'India', country_code: 'IN', timezone: 'Asia/Kolkata' }] };
const AIR = { current: { us_aqi: 172.4, european_aqi: 88, pm2_5: 95.2, pm10: 160.1, ozone: 40, nitrogen_dioxide: 51.6, uv_index: 4.2 } };

describe('air quality', () => {
  it.each([
    ['air quality in Delhi', 'delhi'],
    ["what's the air quality in New York today?", 'new york'],
    ['aqi london', 'london'],
    ['london aqi', 'london'],
    ['Delhi air quality', 'delhi'],
    ['how is the air pollution near Paris', 'paris'],
    ['is the air bad today', null],
    ['is the air good for a run', null],
    ['is the air ok to go outside', null],
    ['is the air safe for a walk in Denver', 'denver'],
    ['air quality', null],
    ['air quality here', null],
    ['air quality in 98682', '98682'],
    ['air quality in 3000', '3000'],
    ['air quality for Running Springs', 'running springs'],
    ['is the air ok for running today', null],
    ['is the air good for a run this morning', null],
    ['air quality in The Hague', 'the hague'],
    ['show me air quality', null],
    ['air quality where i am', null],
    ['air quality at my location', null],
    ['AQI near my location', null],
    ['air quality in Springfield', 'springfield'],
    ['98682 aqi', '98682'],
    ['what is the current aqi', null],
    ['Paris pollution levels', 'paris'],
  ])('reads "%s"', (text, place) => {
    expect(detectAir(text)).toEqual({ kind: 'air', place });
  });

  it('leaves questions about air quality in general to the model', () => {
    for (const s of ['what causes air pollution', 'how is aqi calculated', 'what is an aqi', 'write a poem about smog levels', 'why is air quality worse in winter']) {
      expect(detectAir(s), s).toBeNull();
    }
    expect(detectAir('weather in London')).toBeNull();
    // Questions that only mention the air, and pollution of something else.
    for (const s of ['How does air pollution affect health?', 'can air pollution give you a headache', 'water pollution levels in Paris', 'noise pollution levels near me', 'tell me about air quality', 'is air pollution worse in winter', 'air quality for tomorrow', 'aqi in the summer', 'air quality for the weekend', 'aqi in the morning']) {
      expect(detectAir(s), s).toBeNull();
    }
  });

  it('names the bands on both scales', () => {
    expect([0, 50, 51, 101, 151, 201, 301].map(usBand)).toEqual([
      'Good',
      'Good',
      'Moderate',
      'Unhealthy for sensitive groups',
      'Unhealthy',
      'Very unhealthy',
      'Hazardous',
    ]);
    expect([10, 30, 50, 70, 90, 120].map(euBand)).toEqual(['Good', 'Fair', 'Moderate', 'Poor', 'Very poor', 'Extremely poor']);
  });

  it('answers with a card on the reader\'s scale, and both scales in the rows', () => {
    const us = airAnswer('Delhi', AIR, true);
    expect(us.card?.headline).toBe('172 · Unhealthy');
    expect(us.card?.lead).toBe('US AQI');
    expect(us.card?.sub).toContain('Everyone should cut down');
    expect(us.card?.rows?.map((r) => r.label)).toEqual(['US AQI', 'European AQI', 'PM2.5', 'PM10', 'Ozone', 'Nitrogen dioxide', 'UV index']);
    const eu = airAnswer('Delhi', AIR, false);
    expect(eu.card?.headline).toBe('88 · Very poor');
    expect(eu.card?.rows?.find((r) => r.label === 'PM2.5')?.value).toBe('95 µg/m³');
  });

  it('says so when there is no reading', () => {
    const a = airAnswer('Nowhere', { current: { us_aqi: null, european_aqi: null } }, true);
    expect(a.card).toBeUndefined();
    expect(a.markdown).toContain('no air quality reading');
  });

  it('looks the place up, then asks Open-Meteo for the air with only its coordinates', async () => {
    const calls = mockFetch({ 'geocoding-api.open-meteo.com': GEO, 'air-quality-api.open-meteo.com': AIR });
    const a = await getAir({ kind: 'air', place: 'delhi' }, true);
    expect(a.card?.label).toBe('Air quality · Delhi, India');
    const air = calls.find((c) => c.includes('air-quality-api'));
    expect(air).toContain('latitude=28.65');
    expect(air).not.toContain('delhi');
  });

  it('is part of Weather, and goes to the model with Weather off', async () => {
    mockFetch({ 'geocoding-api.open-meteo.com': GEO, 'air-quality-api.open-meteo.com': AIR });
    const r = route('air quality in Delhi', DEFAULT_TOOLS);
    expect(r).toEqual({ tool: 'weather', intent: { kind: 'air', place: 'delhi' } });
    expect((await runTool(r as Exclude<typeof r, null | { tool: 'wikipedia' }>)).card?.label).toBe('Air quality · Delhi, India');
    expect(route('air quality in Delhi', { ...DEFAULT_TOOLS, weather: false })).toBeNull();
    expect(route('weather in Delhi', DEFAULT_TOOLS)).toEqual({ tool: 'weather', intent: { place: 'delhi', day: 'now' } });
  });
});
