import { describe, expect, it, vi } from 'vitest';
import { detectDate, formatTimeIn, instantAt, zoneFor, zoneOffset } from '../src/onebox/datetime';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';

const winter = new Date(Date.UTC(2026, 11, 9, 12, 0));
const summer = new Date(Date.UTC(2026, 6, 1, 12, 0));

describe('time zone maths', () => {
  it('knows offsets, summer time included', () => {
    expect(zoneOffset('Europe/London', winter)).toBe(0);
    expect(zoneOffset('Europe/London', summer)).toBe(60);
    expect(zoneOffset('Asia/Kolkata', winter)).toBe(330);
    expect(zoneOffset('America/Los_Angeles', summer)).toBe(-420);
  });

  it('finds the instant a wall clock shows a time', () => {
    expect(instantAt('Europe/London', 15, 0, winter).toISOString()).toBe('2026-12-09T15:00:00.000Z');
    expect(instantAt('America/Los_Angeles', 9, 0, summer).toISOString()).toBe('2026-07-01T16:00:00.000Z');
    // Late at night UTC it is already tomorrow in Tokyo: "9am Tokyo" means Tokyo's today.
    expect(instantAt('Asia/Tokyo', 9, 0, new Date(Date.UTC(2026, 11, 9, 20))).toISOString()).toBe('2026-12-10T00:00:00.000Z');
    // 2:30 doesn't happen in New York on 8 March 2026; it reads as 3:30 EDT.
    const gap = instantAt('America/New_York', 2, 30, new Date(Date.UTC(2026, 2, 8, 17)));
    expect(gap.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('maps abbreviations and cities', () => {
    expect(zoneFor('PST')).toBe('America/Los_Angeles');
    expect(zoneFor('utc')).toBe('UTC');
    expect(zoneFor('tokyo')).toBe('Asia/Tokyo');
    expect(zoneFor('atlantis')).toBeNull();
    // Names inherited from Object are not zones.
    expect(zoneFor('constructor')).toBeNull();
    expect(zoneFor('toString')).toBeNull();
  });
});

describe('detecting conversions', () => {
  it.each([
    ['3pm London in Tokyo', { hour: 15, minute: 0, from: 'london', to: 'tokyo' }],
    ['what time is 9:30am new york time in paris?', { hour: 9, minute: 30, from: 'new york', to: 'paris' }],
    ['convert 9am pst to cet', { hour: 9, minute: 0, from: 'pst', to: 'cet' }],
    ['15:00 utc to local time', { hour: 15, minute: 0, from: 'utc', to: null }],
    ['noon in sydney to my time', { hour: 12, minute: 0, from: 'sydney', to: null }],
    ["when it's 9am in tokyo, what time is it in london", { hour: 9, minute: 0, from: 'tokyo', to: 'london' }],
    ['15:00 z to utc', { hour: 15, minute: 0, from: 'z', to: 'utc' }],
    ['15:00 utc to z', { hour: 15, minute: 0, from: 'utc', to: 'z' }],
  ])('%s', (q, want) => {
    expect(detectDate(q, winter)).toEqual({ kind: 'convert', ...want });
  });

  it('needs a real clock time', () => {
    expect(detectDate('3 london in tokyo', winter)).toBeNull();
    expect(detectDate('13pm london in tokyo', winter)).toBeNull();
    expect(detectDate('25:00 london in tokyo', winter)).toBeNull();
    expect(detectDate('3pm london to london', winter)).toBeNull();
    expect(detectDate('3pm x to london', winter)).toBeNull();
  });
});

describe('answers', () => {
  const ask = async (q: string, now = winter, tools = DEFAULT_TOOLS) => {
    const r = route(q, tools, now);
    if (r?.tool !== 'datetime') throw new Error(`expected datetime for ${q}`);
    return runTool(r, now);
  };

  it('converts, noting the day when it changes', async () => {
    const a = await ask('3pm London in Tokyo');
    // Expected text comes from the same formatter, so the test passes in any host locale.
    const tokyo = formatTimeIn('Asia/Tokyo', new Date(Date.UTC(2026, 11, 9, 15)));
    expect(a.card?.headline).toBe(tokyo.time);
    expect(a.markdown).toContain(tokyo.date);
    expect(a.card?.label).toBe('Time zones · London → Tokyo');
    const b = await ask('9am PST to CET', summer);
    expect(b.card?.headline).toBe(formatTimeIn('Europe/Paris', new Date(Date.UTC(2026, 6, 1, 16))).time);
    expect(b.card?.label).toBe('Time zones · PST → CET');
  });

  it('looks unknown places up only when Weather is on', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return Response.json({ results: [{ name: 'Palo Alto', latitude: 37.4, longitude: -122.1, timezone: 'America/Los_Angeles' }] });
    });
    try {
      const off = await ask('3pm palo alto in london', winter, { ...DEFAULT_TOOLS, weather: false });
      expect(off.markdown).toContain('Turn on Weather');
      expect(calls).toHaveLength(0);
      const on = await ask('3pm palo alto in london');
      expect(on.card?.headline).toBe(formatTimeIn('Europe/London', new Date(Date.UTC(2026, 11, 9, 23))).time);
      expect(calls).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
