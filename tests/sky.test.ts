import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';
import { detectSky, moonOn, moonPhaseTime, nextMoon, sunTimes } from '../src/onebox/sky';

const near = (got: Date, want: string, minutes: number) =>
  expect(Math.abs(got.getTime() - Date.parse(want)) / 60_000).toBeLessThan(minutes);

describe('moon', () => {
  it('matches Meeus’ worked example', () => {
    // New moon of 1977 February 18, 03:37:42 TD (Meeus, example 49.a).
    near(moonPhaseTime(-283), '1977-02-18T03:37:42Z', 2);
  });

  it('finds the next full and new moons', () => {
    near(nextMoon('full', new Date('2025-01-01T00:00:00Z')), '2025-01-13T22:27:00Z', 5);
    near(nextMoon('new', new Date('2025-01-14T00:00:00Z')), '2025-01-29T12:36:00Z', 5);
  });

  it('names the phase', () => {
    expect(moonOn(new Date('2025-01-13T22:00:00Z')).name).toBe('Full moon');
    expect(moonOn(new Date('2025-01-13T22:00:00Z')).lit).toBeGreaterThan(0.99);
    expect(moonOn(new Date('2025-01-29T12:00:00Z')).name).toBe('New moon');
    expect(moonOn(new Date('2025-01-21T12:00:00Z')).name).toBe('Last quarter');
    expect(moonOn(new Date('2025-01-06T12:00:00Z')).name).toMatch(/First quarter|Waxing/);
  });
});

describe('sun', () => {
  it('times sunrise and sunset', () => {
    const london = sunTimes(2025, 5, 21, 51.5074, -0.1278);
    if (london.kind !== 'normal') throw new Error('expected a normal day');
    // 04:43 and 21:21 BST.
    near(london.rise, '2025-06-21T03:43:00Z', 3);
    near(london.set, '2025-06-21T20:21:00Z', 3);
  });

  it('picks the solar cycle of the civil date', () => {
    // Apia is at −171.8° but on UTC+13: its June 21 noon is June 20, 23:28 UTC (12:28 local), not
    // June 21, 23:28 UTC, which is already June 22 there.
    const apia = sunTimes(2026, 5, 21, -13.83, -171.77, { zone: 'Pacific/Apia' });
    near(apia.noon, '2026-06-20T23:28:00Z', 5);
    // Without a zone the longitude decides, as before.
    near(sunTimes(2026, 5, 21, -13.83, -171.77).noon, '2026-06-21T23:28:00Z', 5);
  });

  it('keeps years below 100', () => {
    const early = sunTimes(50, 5, 21, 51.5, 0);
    expect(early.noon.getUTCFullYear()).toBe(50);
  });

  it('keeps year 0 on its own civil date', () => {
    // Intl names year 0 as 1 BC; the civil check must not read it as year 1 and shift the day.
    const zero = sunTimes(0, 5, 21, 51.5, 0, { zone: 'Europe/London' });
    expect(zero.noon.getUTCFullYear()).toBe(0);
    expect(zero.noon.getUTCMonth()).toBe(5);
    expect(zero.noon.getUTCDate()).toBe(21);
  });

  it('knows polar night and midnight sun', () => {
    expect(sunTimes(2025, 11, 21, 69.65, 18.96).kind).toBe('polar-night');
    expect(sunTimes(2025, 5, 21, 69.65, 18.96).kind).toBe('midnight-sun');
  });
});

describe('detecting', () => {
  const today = new Date(2026, 11, 9);
  it.each([
    ['moon phase', { kind: 'moon', date: null }],
    ["what's the phase of the moon tonight?", { kind: 'moon', date: null }],
    ['when is the next full moon', { kind: 'next-moon', phase: 'full' }],
    ['next new moon', { kind: 'next-moon', phase: 'new' }],
    ['sunset in Paris', { kind: 'sun', place: 'paris', day: 'today' }],
    ['what time is sunrise in tokyo tomorrow', { kind: 'sun', place: 'tokyo', day: 'tomorrow' }],
    ['when does the sun set', { kind: 'sun', place: null, day: 'today' }],
    ['day length in oslo', { kind: 'sun', place: 'oslo', day: 'today' }],
  ])('%s', (q, want) => {
    expect(detectSky(q, today)).toEqual(want);
  });

  it('reads dates', () => {
    expect(detectSky('moon phase on july 4 2026', today)).toEqual({ kind: 'moon', date: new Date(2026, 6, 4) });
    expect(detectSky('sunrise in rome on june 21 2026', today)).toMatchObject({ day: new Date(2026, 5, 21) });
    expect(detectSky('moon phase on someday', today)).toBeNull();
    expect(detectSky('what is a moon', today)).toBeNull();
    // An option the geocoder offered for places sharing a name can be typed back.
    expect(detectSky('sunset in springfield, illinois, united states (39.80, -89.64) tomorrow', today)).toEqual({ kind: 'sun', place: 'springfield, illinois, united states (39.80, -89.64)', day: 'tomorrow' });
    expect(detectSky('when does the sun rise in são paulo', today)).toEqual({ kind: 'sun', place: 'são paulo', day: 'today' });
    expect(detectSky('sunset boulevard cast', today)).toBeNull();
  });
});

describe('answers', () => {
  const now = new Date('2026-06-21T08:00:00Z');

  it('looks places up only when Weather is on', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return Response.json({ results: [{ name: 'London', latitude: 51.5074, longitude: -0.1278, timezone: 'Europe/London', country: 'United Kingdom' }] });
    });
    try {
      const off = route('sunset in london', { ...DEFAULT_TOOLS, weather: false }, now);
      if (off?.tool !== 'sky') throw new Error('expected sky');
      expect((await runTool(off, now)).markdown).toContain('Turn on Weather');
      expect(calls).toHaveLength(0);
      const on = route('sunset in london', DEFAULT_TOOLS, now);
      if (on?.tool !== 'sky') throw new Error('expected sky');
      const a = await runTool(on, now);
      // Expected times use the same formatter, so the test passes in any host locale; the UTC
      // times are checked against the almanac separately.
      const day = sunTimes(2026, 5, 21, 51.5074, -0.1278, { zone: 'Europe/London' });
      if (day.kind !== 'normal') throw new Error('expected a normal day');
      near(day.rise, '2026-06-21T03:43:00Z', 3);
      near(day.set, '2026-06-21T20:21:00Z', 3);
      const t = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'Europe/London' });
      expect(a.card?.headline).toBe(`☀️ ${t(day.rise)} – ${t(day.set)}`);
      expect(a.card?.sub).toMatch(/^16 h 3\d min of daylight/);
      expect(calls).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes tomorrow as the next date in the place, across a clock change', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ results: [{ name: 'New York', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York', country: 'United States' }] }));
    try {
      // 04:30 UTC on March 8 2026 is still March 7 in New York; tomorrow is March 8, not March 9.
      const at = new Date('2026-03-08T04:30:00Z');
      const r = route('sunset in new york tomorrow', DEFAULT_TOOLS, at);
      if (r?.tool !== 'sky') throw new Error('expected sky');
      const want = new Date(Date.UTC(2026, 2, 8, 12)).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
      expect((await runTool(r, at)).card?.lead).toBe(want);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('answers moon questions with no network', async () => {
    const r = route('next full moon', DEFAULT_TOOLS, now);
    if (r?.tool !== 'sky') throw new Error('expected sky');
    const a = await runTool(r, now);
    expect(a.card?.label).toBe('Next full moon 🌕');
    expect(a.card?.headline).toContain('2026');
  });
});
