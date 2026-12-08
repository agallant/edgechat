import { describe, expect, it, vi } from 'vitest';
import { detectCalc, evaluate, formatNumber } from '../src/onebox/calc';
import { detectCurrency } from '../src/onebox/currency';
import { escapeRegExp } from '../src/onebox/regex';
import { daysBetween, detectDate, parseDate, zoneForCity } from '../src/onebox/datetime';
import { detectDefine } from '../src/onebox/dictionary';
import { detectRandom, randomInt } from '../src/onebox/random';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';
import { convert, detectConversion } from '../src/onebox/units';
import { describeCode, detectWeather } from '../src/onebox/weather';
import { clip, detectLookup } from '../src/onebox/wikipedia';

const today = new Date(2026, 11, 8); // Tue 8 Dec 2026

describe('calculator', () => {
  it.each([
    ['2+2', 4],
    ['what is 12 * 7?', 84],
    ['(3 + 4) * 2^3', 56],
    ['-2^2', -4],
    ['2^3^2', 512],
    ['15% of 84', 12.6],
    ['what is 20 percent of 50', 10],
    ['50 + 10%', 55],
    ['50 + 10% of 200', 70],
    ['200 - 10% * 50', 195],
    ['sqrt(144) + 1', 13],
    ['square root of 81', 9],
    ['5!', 120],
    ['12 times 7', 84],
    ['100 divided by 8', 12.5],
    ['3 squared', 9],
    ['1,000 * 3', 3000],
    ['max(3, 9, 2)', 9],
    ['2pi', 2 * Math.PI],
    ['17 mod 5', 2],
    ['3 x 4', 12],
    ['calculate 0.1 + 0.2', 0.30000000000000004],
  ])('%s = %d', (q, want) => {
    expect(detectCalc(q)?.value).toBeCloseTo(want, 10);
  });

  it.each([
    'hello',
    '42',
    'what is 1984',
    'what is love',
    'tell me a joke about 2 cats',
    'I have 3 apples and 2 oranges',
    'write a haiku',
    'what is the time',
    'e',
  ])('ignores %s', (q) => {
    expect(detectCalc(q)).toBeNull();
  });

  it('handles word percentages and tips', () => {
    expect(detectCalc('30 is what percent of 120')?.value).toBe(25);
    expect(detectCalc('18% tip on $64.50')?.value).toBeCloseTo(11.61, 2);
  });

  it('rejects bad input without throwing', () => {
    expect(evaluate('2 +')).toBeNull();
    expect(evaluate('1/0')).toBeNull();
    expect(evaluate('foo(2)')).toBeNull();
  });

  it('formats without float noise', () => {
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatNumber(1 / 3)).toBe('0.3333333333');
  });
});

describe('unit conversion', () => {
  it.each([
    ['5 km to miles', 'miles', 3.10686],
    ['convert 10 kg to lbs', 'lbs', 22.0462],
    ['72 f in c', 'c', 22.2222],
    ['100 degrees celsius to fahrenheit', 'fahrenheit', 212],
    ['3 cups in ml', 'ml', 709.765],
    ['how many ounces in a pound', 'ounces', 16],
    ['how many feet in a mile?', 'feet', 5280],
    ['60 mph to km/h', 'km/h', 96.5606],
    ['2 acres in square meters', 'square meters', 8093.71],
    ['1 gib to mb', 'mb', 1073.74],
  ])('%s', (q, to, want) => {
    const c = detectConversion(q);
    expect(c?.to).toBe(to);
    expect(c?.result).toBeCloseTo(want, 1);
  });

  it('refuses mismatched units and non-conversions', () => {
    expect(detectConversion('5 km to kg')).toBeNull();
    expect(detectConversion('I walked 5 km to the shop')).toBeNull();
    expect(convert(0, 'c', 'k')).toBeCloseTo(273.15);
  });
});

describe('currency', () => {
  it.each([
    ['100 usd to eur', { amount: 100, from: 'USD', to: 'EUR' }],
    ['convert 50 dollars into yen', { amount: 50, from: 'USD', to: 'JPY' }],
    ['$20 in euros', { amount: 20, from: 'USD', to: 'EUR' }],
    ['how much is 1,500 GBP in USD?', { amount: 1500, from: 'GBP', to: 'USD' }],
    ['usd to jpy', { amount: 1, from: 'USD', to: 'JPY' }],
    ['exchange rate eur to chf', { amount: 1, from: 'EUR', to: 'CHF' }],
    ['10 pounds in dollars', { amount: 10, from: 'GBP', to: 'USD' }],
  ])('%s', (q, want) => {
    expect(detectCurrency(q)).toEqual(want);
  });

  it('leaves weights and chat alone', () => {
    expect(detectCurrency('10 pounds in kg')).toBeNull();
    expect(detectCurrency('the cat sat on the mat')).toBeNull();
  });
});

describe('dates and times', () => {
  it('answers now questions', () => {
    expect(detectDate('what time is it?', today)).toEqual({ kind: 'now', what: 'time' });
    expect(detectDate("what's the date today", today)).toEqual({ kind: 'now', what: 'date' });
    expect(detectDate('what day is it', today)).toEqual({ kind: 'now', what: 'day' });
  });

  it('finds time in a place', () => {
    expect(detectDate('what time is it in Tokyo?', today)).toEqual({ kind: 'time-in', place: 'tokyo' });
    expect(detectDate('current time in new york', today)).toEqual({ kind: 'time-in', place: 'new york' });
  });

  it('counts days until', () => {
    const r = detectDate('how many days until christmas?', today);
    expect(r?.kind).toBe('until');
    if (r?.kind === 'until') expect(daysBetween(today, r.date)).toBe(17);
    const ny = detectDate('days until 2027-01-01', today);
    if (ny?.kind === 'until') expect(daysBetween(today, ny.date)).toBe(24);
  });

  it('finds weekdays', () => {
    const r = detectDate('what day of the week was July 4, 1976?', today);
    expect(r?.kind).toBe('weekday');
    if (r?.kind === 'weekday') expect(r.date.getDay()).toBe(0); // Sunday
  });

  it('parses dates', () => {
    expect(parseDate('feb 30 2027', today)).toBeNull();
    expect(parseDate('feb 30', today)).toBeNull();
    // Leap day: from March 1, 2028 the next one is in 2032, not a rolled-over March 1.
    const leap = parseDate('feb 29', new Date(2028, 2, 1));
    expect([leap?.getFullYear(), leap?.getMonth(), leap?.getDate()]).toEqual([2032, 1, 29]);
    const soon = parseDate('feb 29', new Date(2027, 0, 10));
    expect([soon?.getFullYear(), soon?.getMonth(), soon?.getDate()]).toEqual([2028, 1, 29]);
    expect(parseDate('12/25/2027', today)?.getFullYear()).toBe(2027);
    expect(parseDate('march 3rd', today)?.getFullYear()).toBe(2027);
    expect(parseDate('thanksgiving', today)?.getDate()).toBe(25); // 25 Nov 2027
  });

  it('maps cities to zones', () => {
    expect(zoneForCity('Tokyo')).toBe('Asia/Tokyo');
    expect(zoneForCity('new york')).toBe('America/New_York');
    expect(zoneForCity('San Francisco')).toBe('America/Los_Angeles');
    expect(zoneForCity('Atlantis')).toBeNull();
  });

  it('ignores other questions', () => {
    expect(detectDate('what time does the store close', today)).toBeNull();
    expect(detectDate('days of our lives', today)).toBeNull();
  });
});

describe('random', () => {
  it('detects coins, dice, numbers and picks', () => {
    expect(detectRandom('flip a coin')).toEqual({ kind: 'coin', count: 1 });
    expect(detectRandom('roll a d20')).toEqual({ kind: 'dice', count: 1, sides: 20 });
    expect(detectRandom('roll 2d6')).toEqual({ kind: 'dice', count: 2, sides: 6 });
    expect(detectRandom('roll two dice')).toEqual({ kind: 'dice', count: 2, sides: 6 });
    expect(detectRandom('random number between 1 and 100')).toEqual({ kind: 'number', min: 1, max: 100 });
    expect(detectRandom('pick one: pizza, sushi or tacos')).toEqual({ kind: 'pick', options: ['pizza', 'sushi', 'tacos'] });
    expect(detectRandom('tell me about dice games')).toBeNull();
    // The 32-bit sampler covers 2^32 values; one more would never finish.
    expect(detectRandom('random number between 0 and 4294967295')).toEqual({ kind: 'number', min: 0, max: 4294967295 });
    expect(detectRandom('random number between 0 and 4294967296')).toBeNull();
    expect(detectRandom('random number between 1 and 99999999999999999999')).toBeNull();
    expect(() => randomInt(0, 4294967296)).toThrow(RangeError);
    const big = randomInt(0, 4294967295);
    expect(big >= 0 && big <= 4294967295).toBe(true);
  });

  it('stays in range', () => {
    for (let i = 0; i < 200; i++) {
      const n = randomInt(3, 7);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(7);
    }
  });
});

describe('weather', () => {
  it.each([
    ['weather in Paris', 'paris', 'now'],
    ["what's the weather like in New York today?", 'new york', 'today'],
    ['will it rain tomorrow in London', 'london', 'tomorrow'],
    ['paris weather', 'paris', 'now'],
    ['forecast for berlin this week', 'berlin', 'week'],
    ['how cold is it in Oslo', 'oslo', 'now'],
    ["what's the weather?", null, 'now'],
    ['do I need an umbrella today', null, 'today'],
    ["what's the temperature in Paris", 'paris', 'now'],
    ['temperature in Madrid tomorrow', 'madrid', 'tomorrow'],
    ['what is the temperature outside', null, 'now'],
    ['what temperature is it in Paris?', 'paris', 'now'],
    ["what's the temperature tomorrow", null, 'tomorrow'],
    ['weather in Fairview, Williamson, Tennessee, United States', 'fairview, williamson, tennessee, united states', 'now'],
  ])('%s', (q, place, day) => {
    expect(detectWeather(q)).toEqual({ place, day });
  });

  it.each([
    'why does it rain',
    'what causes snow?',
    'I love sunny days',
    'write a poem about the weather',
    'what is the temperature of the sun',
    'at what temperature does water boil',
    'body temperature of a cat',
  ])('ignores %s', (q) => {
    expect(detectWeather(q)).toBeNull();
  });

  it('describes WMO codes', () => {
    expect(describeCode(0)).toBe('Clear sky');
    expect(describeCode(63)).toBe('Rain');
    expect(describeCode(95)).toBe('Thunderstorm');
  });
});

describe('dictionary', () => {
  it('detects definitions', () => {
    expect(detectDefine('define serendipity')).toBe('serendipity');
    expect(detectDefine('What does "ephemeral" mean?')).toBe('ephemeral');
    expect(detectDefine('meaning of ice cream')).toBe('ice cream');
    expect(detectDefine('what does it all mean in the grand scheme of the universe')).toBeNull();
  });
});

describe('wikipedia lookup', () => {
  it.each([
    ['Who was Ada Lovelace?', 'ada lovelace'],
    ['When did the Berlin Wall fall?', 'berlin wall fall'],
    ['What is the capital of Australia?', 'capital of australia'],
    ['tell me about the Great Barrier Reef', 'great barrier reef'],
    ['How tall is Mount Everest?', 'mount everest'],
  ])('%s', (q, want) => {
    expect(detectLookup(q)).toBe(want);
  });

  it.each([
    'What should I cook tonight?',
    'what is your name',
    'What is the difference between a list and a tuple?',
    'write a poem about the sea',
    'hello there',
    'What do you think about my plan?',
  ])('ignores %s', (q) => {
    expect(detectLookup(q)).toBeNull();
  });

  it('clips to whole sentences', () => {
    expect(clip('One. Two two. Three three three.', 20)).toBe('One. Two two.');
  });
});

describe('router', () => {
  it('routes each kind of question to one tool', () => {
    const r = (q: string) => route(q, DEFAULT_TOOLS, today)?.tool ?? null;
    expect(r('what is 15% of 80')).toBe('calculator');
    expect(r('5 miles in km')).toBe('units');
    expect(r('100 usd to eur')).toBe('currency');
    expect(r('weather in Rome')).toBe('weather');
    expect(r('define lucid')).toBe('dictionary');
    expect(r('who invented the telephone')).toBe('wikipedia');
    expect(r('flip a coin')).toBe('random');
    expect(r('what time is it')).toBe('datetime');
    expect(r('write me a limerick about a cat')).toBeNull();
    expect(r('Explain recursion like I am five')).toBeNull();
  });

  it('respects the settings', () => {
    const off = { ...DEFAULT_TOOLS, offline: false, weather: false };
    expect(route('2+2', off)).toBeNull();
    expect(route('weather in Rome', off)).toBeNull();
    // Switched-off tools go to the model, not to a Wikipedia search.
    const wikiOnly = { ...DEFAULT_TOOLS, weather: false, currency: false, dictionary: false };
    expect(route('what is the weather in Paris?', wikiOnly)).toBeNull();
    expect(route('what is 100 usd to eur', wikiOnly)).toBeNull();
    expect(route('what is the meaning of serendipity', wikiOnly)).toBeNull();
    expect(route('who invented the telephone', wikiOnly)?.tool).toBe('wikipedia');
  });

  it('only looks up unknown towns online when Weather is on', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return Response.json({ results: [{ name: 'Palo Alto', latitude: 37.4, longitude: -122.1, timezone: 'America/Los_Angeles' }] });
    });
    try {
      const local = route('time in Palo Alto', { ...DEFAULT_TOOLS, weather: false }, today);
      if (local?.tool !== 'datetime') throw new Error('expected datetime');
      expect((await runTool(local, today)).markdown).toContain('Turn on Weather');
      expect(calls).toHaveLength(0);
      const online = route('time in Palo Alto', DEFAULT_TOOLS, today);
      if (online?.tool !== 'datetime') throw new Error('expected datetime');
      expect((await runTool(online, today)).card?.label).toBe('Time · Palo Alto');
      expect(calls).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('answers offline tools', async () => {
    const calc = route('12*12', DEFAULT_TOOLS, today);
    if (!calc || calc.tool === 'wikipedia') throw new Error('expected calculator');
    const a = await runTool(calc, today);
    expect(a.markdown).toBe('12*12 = **144**');
    expect(a.card?.headline).toBe('144');
    const until = route('how many days until christmas', DEFAULT_TOOLS, today);
    if (!until || until.tool === 'wikipedia') throw new Error('expected datetime');
    expect((await runTool(until, today)).card?.headline).toBe('17 days');
  });
});

describe('escapeRegExp', () => {
  it('escapes every metacharacter, backslash included', () => {
    for (const s of ['a\\b', '$5.00', '(x)|[y]*+?^{1}', 'km/h']) {
      expect(new RegExp(`^${escapeRegExp(s)}$`).test(s)).toBe(true);
    }
    expect(new RegExp(escapeRegExp('a.c')).test('abc')).toBe(false);
  });
});
