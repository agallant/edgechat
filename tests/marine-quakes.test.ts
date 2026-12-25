import { afterEach, describe, expect, it, vi } from 'vitest';
import { compass, detectMarine, marineAnswer, seaState } from '../src/onebox/marine';
import { ago, detectQuakes, getQuakes, quakeAnswer } from '../src/onebox/quakes';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

describe('detectMarine', () => {
  it.each([
    ['waves in Biarritz', 'biarritz', 'now'],
    ['what is the surf like at Bondi tomorrow?', 'bondi', 'tomorrow'],
    ['sea temperature in Nice', 'nice', 'now'],
    ['Ericeira surf forecast', 'ericeira', 'now'],
    ['swell at Mavericks', 'mavericks', 'now'],
    ['water temperature in Miami beach', 'miami beach', 'now'],
    ['marine forecast for Brighton', 'brighton', 'now'],
    ['how big are the waves at Nazaré today', 'nazaré', 'now'],
    ['waves in Surf City, NC', 'surf city, nc', 'now'],
    // A place whose name is also a kind of wave.
    ['surf forecast in Delta, BC', 'delta, bc', 'now'],
  ])('"%s" asks about the sea at %s', (q, place, day) => {
    expect(detectMarine(q)).toEqual({ kind: 'marine', place, day });
  });

  it('asks for conditions here', () => {
    expect(detectMarine('surf forecast')).toEqual({ kind: 'marine', place: null, day: 'now' });
    expect(detectMarine("what's the sea temperature")).toEqual({ kind: 'marine', place: null, day: 'now' });
    expect(detectMarine('how are the waves')).toEqual({ kind: 'marine', place: null, day: 'now' });
    // The request words before the ask aren't a place.
    expect(detectMarine('show me waves')).toEqual({ kind: 'marine', place: null, day: 'now' });
    expect(detectMarine('check surf')).toEqual({ kind: 'marine', place: null, day: 'now' });
    // The bare form of the /sea shortcut.
    expect(detectMarine('wave height')).toEqual({ kind: 'marine', place: null, day: 'now' });
  });

  it.each([
    'how do waves form',
    'tide times in Brighton',
    'radio waves in space',
    'a heat wave in Paris',
    'write a poem about the waves',
    'best surf board for beginners',
    'water temperature for green tea',
    'what is a swell',
    'the waves',
    'what are gravitational waves?',
    'what are seismic waves',
    'weather in Surf City, NC',
  ])('leaves "%s" alone', (q) => {
    expect(detectMarine(q)).toBeNull();
  });

  it('is part of Weather', () => {
    expect(route('waves in Biarritz', DEFAULT_TOOLS)).toEqual({ tool: 'weather', intent: { kind: 'marine', place: 'biarritz', day: 'now' } });
    expect(route('waves in Biarritz', { ...DEFAULT_TOOLS, weather: false })).toBeNull();
  });
});

describe('marineAnswer', () => {
  const data = {
    current: { wave_height: 2.66, wave_direction: 300, wave_period: 16.7, swell_wave_height: 2.48, swell_wave_period: 14.3, swell_wave_direction: 298, sea_surface_temperature: 15.4 },
    daily: { time: ['2026-12-24', '2026-12-25', '2026-12-26'], wave_height_max: [2.66, 2.36, 1.42], wave_period_max: [16.7, 15, 12], wave_direction_dominant: [300, 290, 280] },
  };

  it('describes the sea now', () => {
    const a = marineAnswer('Ericeira', 'now', data, false);
    expect(a.card?.headline).toBe('2.7 m waves · Rough');
    expect(a.card?.rows).toContainEqual({ label: 'Wave period', value: '17 s, from the WNW' });
    expect(a.card?.rows).toContainEqual({ label: 'Swell', value: '2.5 m at 14 s, from the WNW' });
    expect(a.card?.rows).toContainEqual({ label: 'Sea temperature', value: '15°C' });
    expect(a.card?.rows).toContainEqual({ label: 'Tomorrow', value: 'up to 2.4 m' });
  });

  it('describes tomorrow', () => {
    const a = marineAnswer('Ericeira', 'tomorrow', data, false);
    expect(a.card?.lead).toBe('Tomorrow');
    expect(a.card?.headline).toBe('Waves up to 2.4 m · Moderate');
    // The temperature is today's, and says so.
    expect(a.card?.rows).toContainEqual({ label: 'Sea temperature now', value: '15°C' });
  });

  it("says when tomorrow's forecast is missing", () => {
    const a = marineAnswer('Ericeira', 'tomorrow', { current: data.current }, false);
    expect(a.card?.lead).toBe('Now');
    expect(a.card?.rows).toContainEqual({ label: 'Tomorrow', value: 'no forecast yet; showing current conditions' });
  });

  it('reads sea states from metres even in feet', () => {
    const a = marineAnswer('Mavericks', 'now', { current: { wave_height: 9 } }, true);
    expect(a.card?.headline).toBe('9 ft waves · Rough');
  });

  it('says so inland', () => {
    expect(marineAnswer('Paris', 'now', { current: { wave_height: null, sea_surface_temperature: null } }, false).markdown).toContain('no sea forecast for Paris');
  });

  it('names directions and states', () => {
    expect(compass(0)).toBe('N');
    expect(compass(359)).toBe('N');
    expect(compass(225)).toBe('SW');
    expect(seaState(0.3)).toBe('Smooth');
  });
});

describe('detectQuakes', () => {
  it.each([
    ['recent earthquakes', null, 'recent'],
    ['any earthquakes today?', null, 'day'],
    ['earthquakes near Tokyo', 'tokyo', 'recent'],
    ['was there an earthquake in California today', 'california', 'day'],
    ['latest earthquakes in Japan', 'japan', 'recent'],
    ['show me earthquakes in the last 24 hours', null, 'day'],
    ['have there been any earthquakes near Istanbul recently', 'istanbul', 'recent'],
    ['earthquakes worldwide', null, 'recent'],
    ['earthquakes near Tokyo in the past week', 'tokyo', 'week'],
    ['earthquakes in the past month', null, 'month'],
  ])('"%s" asks for earthquakes near %s', (q, place, span) => {
    expect(detectQuakes(q)).toEqual({ place, span });
  });

  it.each([
    'what causes earthquakes',
    'how do I prepare for an earthquake',
    'the biggest earthquake in history',
    'earthquake insurance quote',
    'the 1906 San Francisco earthquake',
    'write a story about an earthquake',
    'earthquake safety tips',
    'earthquakes in Japan in 2011',
  ])('leaves "%s" alone', (q) => {
    expect(detectQuakes(q)).toBeNull();
  });

  it('routes with or without the place search', () => {
    expect(route('earthquakes near Tokyo', DEFAULT_TOOLS)).toEqual({ tool: 'quakes', intent: { place: 'tokyo', span: 'recent' }, lookup: true });
    expect(route('earthquakes near Tokyo', { ...DEFAULT_TOOLS, weather: false })).toMatchObject({ tool: 'quakes', lookup: false });
    expect(route('recent earthquakes', { ...DEFAULT_TOOLS, earthquakes: false })).toBeNull();
  });
});

describe('quake answers', () => {
  const now = new Date('2026-12-24T15:00:00Z');
  const f = (m: number, place: string, hoursAgo: number, tsunami = 0) => ({
    id: place,
    properties: { mag: m, place, time: now.getTime() - hoursAgo * 3_600_000, url: `https://earthquake.usgs.gov/earthquakes/eventpage/${place}`, tsunami },
  });

  it('lists the latest and names the strongest', () => {
    const a = quakeAnswer([f(4.6, 'A', 1), f(6.1, 'B', 30, 1), f(4.9, 'C', 50)], 'worldwide', 7, now);
    expect(a.card?.headline).toBe('3 · strongest M 6.1');
    expect(a.card?.rows?.[1]).toEqual({ label: 'yesterday', value: 'M 6.1 · B · large ocean quake: see tsunami.gov for any warnings' });
    expect(a.sources?.map((x) => x.url)).toContain('https://www.tsunami.gov/');
    expect(a.sources?.[1]?.url).toContain('/B');
  });

  it('says when there were none', () => {
    expect(quakeAnswer([], 'within 300 km of Paris', 30, now).card?.headline).toBe('None recorded');
  });

  it('says how long ago', () => {
    expect(ago(now.getTime() - 5 * 60_000, now)).toBe('5 min ago');
    expect(ago(now.getTime() - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(ago(now.getTime() - 5 * 86_400_000, now)).toBe('5 days ago');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends only coordinates near a place', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.includes('geocoding-api')) return Response.json({ results: [{ name: 'Tokyo', latitude: 35.69, longitude: 139.69, country: 'Japan' }] });
      if (url.includes('/count')) return Response.json({ count: 12 });
      if (url.includes('orderby=magnitude')) return Response.json({ features: [f(5.1, 'strongest', 200)] });
      return Response.json({ features: [f(3.1, 'near Tokyo', 2)] });
    });
    const a = await getQuakes({ place: 'tokyo', span: 'recent' }, true, now);
    expect(a.card?.headline).toBe('12 · strongest M 5.1');
    expect(a.card?.note).toBe('The latest 1 of 12.');
    const usgs = new URL(calls.find((c) => c.includes('orderby=time')) ?? '');
    expect(usgs.host).toBe('earthquake.usgs.gov');
    expect(usgs.searchParams.get('latitude')).toBe('35.69');
    expect(usgs.searchParams.get('maxradiuskm')).toBe('300');
    expect(usgs.searchParams.get('starttime')).toBe('2026-11-24T15:00:00');
    expect(a.card?.label).toContain('within 300 km of Tokyo');
    // A week asked for is a week, near a place too.
    calls.length = 0;
    await getQuakes({ place: 'tokyo', span: 'week' }, true, now);
    expect(new URL(calls.find((c) => c.includes('orderby=time')) ?? '').searchParams.get('starttime')).toBe('2026-12-17T15:00:00');
  });

  it('asks for Weather to find a place', async () => {
    const a = await getQuakes({ place: 'tokyo', span: 'recent' }, false, now);
    expect(a.markdown).toContain('Turn on Weather');
  });
});
