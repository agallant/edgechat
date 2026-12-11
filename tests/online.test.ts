import { afterEach, describe, expect, it, vi } from 'vitest';
import { getExchange } from '../src/onebox/currency';
import { getDefinition } from '../src/onebox/dictionary';
import { excerptAnswer, withContext } from '../src/onebox/prompt';
import { AmbiguousPlace, detectWeather, geocode, getWeather } from '../src/onebox/weather';
import { searchWikipedia } from '../src/onebox/wikipedia';

function mockFetch(routes: Record<string, unknown | ((url: string) => Response)>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    calls.push(input);
    const key = Object.keys(routes).find((k) => input.includes(k));
    if (!key) return new Response('not found', { status: 404 });
    const v = routes[key];
    return typeof v === 'function' ? (v as (u: string) => Response)(input) : Response.json(v);
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('weather', () => {
  it('geocodes and summarises a forecast', async () => {
    const calls = mockFetch({
      'geocoding-api': { results: [{ name: 'Paris', latitude: 48.85, longitude: 2.35, country: 'France', admin1: 'Île-de-France' }] },
      'api.open-meteo.com': {
        current: { temperature_2m: 11.4, apparent_temperature: 9.6, relative_humidity_2m: 80, wind_speed_10m: 14.2, weather_code: 3 },
        current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' },
        daily: {
          time: ['2026-12-08', '2026-12-09', '2026-12-10'],
          weather_code: [3, 61, 0],
          temperature_2m_max: [12, 10.6, 8],
          temperature_2m_min: [6, 5.2, 1],
          precipitation_probability_max: [10, 80, null],
        },
      },
    });
    const a = await getWeather({ place: 'paris', day: 'tomorrow' });
    expect(calls[0]).toContain('name=paris');
    expect(calls[1]).toContain('latitude=48.85');
    // The scale follows the browser's locale: °F in the US, °C elsewhere.
    const unit = calls[1]?.includes('fahrenheit') ? 'F' : 'C';
    expect(a.card?.label).toBe(`Weather · Paris, Île-de-France, France · °${unit}`);
    expect(a.card?.lead).toBe('Tomorrow');
    expect(a.card?.headline).toBe(`11° / 5°${unit} · Rain`);
    expect(a.card?.sub).toBe('80% chance of rain · now 11°, overcast');
    expect(a.card?.rows?.map((r) => r.label)).toEqual(['Today', 'Tomorrow', expect.any(String)]);
    expect(a.markdown).toContain('**Tomorrow**: Rain');
    expect(a.sources?.[0]?.title).toBe('Open-Meteo');
  });

  it('uses a qualifier to pick among places with the same name', async () => {
    const springfields = {
      results: [
        { name: 'Springfield', latitude: 37.2, longitude: -93.3, country: 'United States', country_code: 'US', admin1: 'Missouri' },
        { name: 'Springfield', latitude: 39.8, longitude: -89.6, country: 'United States', country_code: 'US', admin1: 'Illinois' },
        { name: 'Springfield', latitude: 42.1, longitude: -72.6, country: 'United States', country_code: 'US', admin1: 'Massachusetts' },
      ],
    };
    const calls = mockFetch({ 'geocoding-api': springfields });
    expect((await geocode('springfield, il'))?.name).toBe('Springfield, Illinois, United States');
    expect((await geocode('Springfield, Massachusetts'))?.latitude).toBe(42.1);
    expect(await geocode('springfield, ontario')).toBeNull();
    expect((await geocode('Springfield, IL, USA'))?.latitude).toBe(39.8);
    expect(await geocode('Springfield, IL, Canada')).toBeNull();
    expect((await geocode('springfield'))?.name).toBe('Springfield, Missouri, United States');
    // A qualifier that fits several places asks which one instead of guessing.
    const ambiguous = geocode('springfield, us');
    await expect(ambiguous).rejects.toBeInstanceOf(AmbiguousPlace);
    await expect(ambiguous).rejects.toThrow('Which one?');
    // Two different places with the same label are still two places.
    mockFetch({
      'geocoding-api': {
        results: [
          { name: 'Fairview', latitude: 35.9, longitude: -87.1, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Williamson' },
          { name: 'Fairview', latitude: 35.9, longitude: -87.1, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Williamson' },
          { name: 'Fairview', latitude: 36.3, longitude: -83.5, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Union' },
        ],
      },
    });
    await expect(geocode('fairview, tn')).rejects.toThrow(
      '"fairview, tn" could be Fairview, Williamson, Tennessee, United States or Fairview, Union, Tennessee, United States',
    );
    // An offered option can be typed straight back, county included.
    expect((await geocode('Fairview, Union, Tennessee, United States'))?.latitude).toBe(36.3);
    expect((await geocode('fairview, williamson, tn'))?.latitude).toBe(35.9);
    mockFetch({
      'geocoding-api': {
        results: [
          { name: 'Fairview', latitude: 35.9, longitude: -87.1, country: 'United States', country_code: 'US', admin1: 'Tennessee' },
          { name: 'Fairview', latitude: 35.9, longitude: -87.1, country: 'United States', country_code: 'US', admin1: 'Tennessee' },
        ],
      },
    });
    expect((await geocode('fairview, tn'))?.latitude).toBe(35.9);
    mockFetch({ 'geocoding-api': springfields });
    const weather = getWeather({ place: 'Springfield, US', day: 'now' });
    await expect(weather).rejects.toThrow('"Springfield, US" could be Springfield, Missouri, United States; Springfield, Illinois');
    expect(calls[0]?.endsWith('name=springfield')).toBe(true);
  });

  it('takes an offered county option back through the weather route', async () => {
    const fairviews = {
      results: [
        { name: 'Fairview', latitude: 35.9, longitude: -87.1, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Williamson' },
        { name: 'Fairview', latitude: 36.3, longitude: -83.5, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Union' },
      ],
    };
    const calls = mockFetch({
      'geocoding-api': fairviews,
      'api.open-meteo.com': {
        current: { temperature_2m: 5, apparent_temperature: 3, relative_humidity_2m: 70, wind_speed_10m: 8, weather_code: 0 },
        current_units: { temperature_2m: '°F', wind_speed_10m: 'mph' },
        daily: { time: ['2026-12-08'], weather_code: [0], temperature_2m_max: [9], temperature_2m_min: [1], precipitation_probability_max: [0] },
      },
    });
    const asked = detectWeather('weather in Fairview, TN');
    const err = await getWeather({ place: asked?.place ?? null, day: 'now' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AmbiguousPlace);
    const option = (err as AmbiguousPlace).options.find((o) => o.includes('Union'));
    expect(option).toBe('Fairview, Union, Tennessee, United States');
    const followUp = detectWeather(`weather in ${option}`);
    expect(followUp?.place).toBe('fairview, union, tennessee, united states');
    calls.length = 0;
    const a = await getWeather({ place: followUp?.place ?? null, day: 'now' });
    expect(calls.find((c) => c.startsWith('https://api.open-meteo.com/'))).toContain('latitude=36.3');
    expect(a.card?.label).toContain('Fairview');
  });

  it.each([
    ['share a county', 'Davidson'],
    ['have no county', undefined],
  ])('takes an offered coordinate option back when places %s', async (_, admin2) => {
    const twins = {
      results: [
        { name: 'Oakwood', latitude: 36.1, longitude: -86.8, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2 },
        { name: 'Oakwood', latitude: 36.25, longitude: -86.65, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2 },
      ],
    };
    const calls = mockFetch({
      'geocoding-api': twins,
      'api.open-meteo.com': {
        current: { temperature_2m: 5, apparent_temperature: 3, relative_humidity_2m: 70, wind_speed_10m: 8, weather_code: 0 },
        current_units: { temperature_2m: '°F', wind_speed_10m: 'mph' },
        daily: { time: ['2026-12-08'], weather_code: [0], temperature_2m_max: [9], temperature_2m_min: [1], precipitation_probability_max: [0] },
      },
    });
    const err = await getWeather({ place: 'oakwood, tn', day: 'now' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AmbiguousPlace);
    const options = (err as AmbiguousPlace).options;
    expect(options).toEqual(['Oakwood, Tennessee, United States (36.10, -86.80)', 'Oakwood, Tennessee, United States (36.25, -86.65)']);
    const followUp = detectWeather(`What's the weather in ${options[1]}?`);
    expect(followUp?.place).toBe('oakwood, tennessee, united states (36.25, -86.65)');
    calls.length = 0;
    const a = await getWeather({ place: followUp?.place ?? null, day: 'now' });
    expect(calls.find((c) => c.startsWith('https://api.open-meteo.com/'))).toContain('latitude=36.25');
    expect(a.card?.label).toContain('Oakwood');
  });

  it('picks the place whose coordinates round to the offered ones', async () => {
    const hit = (latitude: number) => ({ name: 'Oakwood', latitude, longitude: -86.8, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Davidson' });
    // 36.1049 and 36.1051 are within the old ±0.006 window of each other, but round apart.
    mockFetch({ 'geocoding-api': { results: [hit(36.1049), hit(36.1051)] } });
    const err = await geocode('oakwood, tn').catch((e: unknown) => e);
    expect((err as AmbiguousPlace).options).toEqual(['Oakwood, Tennessee, United States (36.10, -86.80)', 'Oakwood, Tennessee, United States (36.11, -86.80)']);
    expect((await geocode('Oakwood, Tennessee, United States (36.11, -86.80)'))?.latitude).toBe(36.1051);
    expect((await geocode('Oakwood, Tennessee, United States (36.10, -86.80)'))?.latitude).toBe(36.1049);
  });

  it('offers more digits when two decimals still clash', async () => {
    const hit = (latitude: number) => ({ name: 'Oakwood', latitude, longitude: -86.8, country: 'United States', country_code: 'US', admin1: 'Tennessee', admin2: 'Davidson' });
    mockFetch({ 'geocoding-api': { results: [hit(36.1012), hit(36.1038)] } });
    const err = await geocode('oakwood, tn').catch((e: unknown) => e);
    const options = (err as AmbiguousPlace).options;
    expect(options).toEqual(['Oakwood, Tennessee, United States (36.1012, -86.8000)', 'Oakwood, Tennessee, United States (36.1038, -86.8000)']);
    expect((await geocode(options[1] ?? ''))?.latitude).toBe(36.1038);
    // The two-decimal form can't choose between them, so it asks again rather than guess.
    await expect(geocode('Oakwood, Tennessee, United States (36.10, -86.80)')).rejects.toBeInstanceOf(AmbiguousPlace);
    expect(detectWeather(`weather in ${options[1]}`)?.place).toBe('oakwood, tennessee, united states (36.1038, -86.8000)');
  });

  it('takes back an offered option with accents and a long region name', () => {
    expect(detectWeather('weather in San José, Costa Rica (9.93, -84.08)')?.place).toBe('san josé, costa rica (9.93, -84.08)');
    const long = 'Fairview, Williamson County, Tennessee, United States of America (35.98, -87.12)';
    expect(detectWeather(`what's the weather in ${long}?`)?.place).toBe(long.toLowerCase());
  });

  it('matches an offered option at latitude zero', async () => {
    const hit = (latitude: number, longitude: number) => ({ name: 'Equator Town', latitude, longitude, country: 'Ecuador', country_code: 'EC', admin1: 'Pichincha' });
    mockFetch({ 'geocoding-api': { results: [hit(-0.001, -78.45), hit(-0.2, -78.5)] } });
    const err = await geocode('equator town, ecuador').catch((e: unknown) => e);
    const options = (err as AmbiguousPlace).options;
    expect(options[0]).toBe('Equator Town, Pichincha, Ecuador (0.00, -78.45)');
    expect((await geocode(options[0] ?? ''))?.latitude).toBe(-0.001);
  });

  it('prefers the exact name when resolving an offered option', async () => {
    const hit = (name: string, latitude: number) => ({ name, latitude, longitude: -86.8, country: 'United States', country_code: 'US', admin1: 'Tennessee' });
    mockFetch({ 'geocoding-api': { results: [hit('Springfield', 36.1), hit('Springfield', 36.25), hit('Springfield Gardens', 36.1001)] } });
    expect((await geocode('Springfield, Tennessee, United States (36.10, -86.80)'))?.latitude).toBe(36.1);
  });

  // Open-Meteo matches a name or a postal code, never "name plus region": "vancouver wa" finds nothing.
  const us = (name: string, admin1: string, latitude: number, population?: number) => ({
    name, latitude, longitude: -100, country: 'United States', country_code: 'US', admin1, ...(population ? { population } : {}),
  });
  const PLACES: Record<string, unknown[]> = {
    vancouver: [
      { name: 'Vancouver', latitude: 49.25, longitude: -123.1, country: 'Canada', country_code: 'CA', admin1: 'British Columbia', population: 662248 },
      us('Vancouver', 'Washington', 45.64, 196442),
    ],
    portland: [us('Portland', 'Oregon', 45.5, 652503), us('Portland', 'Maine', 43.66, 66881), us('Portland', 'Indiana', 40.4, 6186)],
    '98682': [us('Vancouver', 'Washington', 45.64, 196442)],
    '20500': [
      us('Washington D.C.', 'District of Columbia', 38.9, 689545),
      { name: 'Arrasate', latitude: 43.06, longitude: -2.49, country: 'Spain', country_code: 'ES', admin1: 'Basque Country' },
    ],
    sw1a: [{ name: 'Westminster Abbey', latitude: 51.5, longitude: -0.13, country: 'United Kingdom', country_code: 'GB', admin1: 'England' }],
    '8001': [
      { name: 'Cape Town', latitude: -33.9, longitude: 18.4, country: 'South Africa', country_code: 'ZA', admin1: 'Western Cape' },
      { name: 'Zurich', latitude: 47.37, longitude: 8.54, country: 'Switzerland', country_code: 'CH', admin1: 'Zurich' },
      { name: 'Somewhere', latitude: -33.8, longitude: 18.5, country: 'South Africa', country_code: 'ZA', admin1: 'Western Cape' },
    ],
    london: [
      { name: 'London', latitude: 51.5, longitude: -0.1, country: 'United Kingdom', country_code: 'GB', admin1: 'England', population: 8961989 },
      { name: 'London', latitude: 42.98, longitude: -81.2, country: 'Canada', country_code: 'CA', admin1: 'Ontario', population: 422324 },
    ],
    washington: [us('Washington D.C.', 'District of Columbia', 38.9, 689545), us('Washington', 'Pennsylvania', 40.2, 13497)],
    'new york': [us('New York', 'New York', 40.7, 8804190)],
    // The place search matches the start of a name: "East" finds Easton.
    east: [us('Easton', 'Washington', 47.2), us('Easton', 'Pennsylvania', 40.7, 27000)],
    'east washington': [us('East Washington', 'Pennsylvania', 40.17)],
    charlottetown: [{ name: 'Charlottetown', latitude: 46.24, longitude: -63.13, country: 'Canada', country_code: 'CA', admin1: 'Prince Edward Island' }],
  };
  const geocoder = () =>
    mockFetch({
      'geocoding-api': (url: string) => Response.json({ results: PLACES[new URL(url).searchParams.get('name')?.toLowerCase() ?? ''] }),
    });

  it('takes a state or region after the name, with or without a comma', async () => {
    geocoder();
    for (const asked of ['vancouver wa', 'Vancouver Washington', 'vancouver, wa', 'Vancouver WA.']) {
      expect((await geocode(asked))?.latitude, asked).toBe(45.64);
    }
    expect((await geocode('portland maine'))?.latitude).toBe(43.66);
    expect((await geocode('portland me'))?.latitude).toBe(43.66);
    expect((await geocode('washington dc'))?.latitude).toBe(38.9);
    // A last word that isn't a state is tried as one only when the whole name finds nothing.
    expect((await geocode('london ontario'))?.latitude).toBe(42.98);
    expect((await geocode('new york'))?.latitude).toBe(40.7);
    expect(await geocode('vancouver texas')).toBeNull();
    // A Canadian province by its abbreviation or name.
    for (const asked of ['vancouver bc', 'Vancouver, BC', 'vancouver british columbia']) {
      expect((await geocode(asked))?.latitude, asked).toBe(49.25);
    }
    // Three-word region names are taken whole.
    expect((await geocode('Charlottetown Prince Edward Island'))?.latitude).toBe(46.24);
  });

  it('searches within the country when a small place ranks past the first results', async () => {
    const pei = { name: 'Georgetown', latitude: 46.18, longitude: -62.53, country: 'Canada', country_code: 'CA', admin1: 'Prince Edward Island' };
    const guyana = { name: 'Georgetown', latitude: 6.8, longitude: -58.16, country: 'Guyana', country_code: 'GY', admin1: 'Demerara-Mahaica' };
    const calls = mockFetch({
      'geocoding-api': (url: string) =>
        Response.json({ results: new URL(url).searchParams.get('countryCode') === 'CA' ? [pei] : [guyana] }),
    });
    expect((await geocode('Georgetown Prince Edward Island'))?.latitude).toBe(46.18);
    expect(calls.at(-1)).toContain('countryCode=CA');
    // No retry when the region names no country.
    const before = calls.length;
    expect(await geocode('Georgetown, Narnia')).toBeNull();
    expect(calls.length - before).toBe(1);
  });

  it('prefers a place with the whole name to a fuzzy match on the split', async () => {
    geocoder();
    expect((await geocode('east washington'))?.latitude).toBe(40.17);
  });

  it('searches only the US for a ZIP+4', async () => {
    const calls = mockFetch({
      'geocoding-api': (url: string) =>
        Response.json({
          results: new URL(url).searchParams.get('countryCode') === 'US'
            ? [us('Floral Park', 'New York', 40.72)]
            : [{ name: 'Cádiz', latitude: 36.5, longitude: -6.3, country: 'Spain', country_code: 'ES', admin1: 'Andalusia' }],
        }),
    });
    expect((await geocode('11001-1234'))?.latitude).toBe(40.72);
    expect(calls.at(-1)).toContain('countryCode=US');
    // Five digits alone may be a postcode anywhere.
    expect((await geocode('11001'))?.latitude).toBe(36.5);
    expect(calls.at(-1)).not.toContain('countryCode');
  });

  it('finds a place by postal code', async () => {
    geocoder();
    for (const q of ['weather in 98682', '98682 weather', 'weather 98682', "what's the forecast for 98682 tomorrow?"]) {
      expect(detectWeather(q)?.place, q).toBe('98682');
    }
    expect(detectWeather('weather in sw1a 1aa')?.place).toBe('sw1a 1aa');
    expect(detectWeather('weather in V6B 1A1')?.place).toBe('v6b 1a1');
    // Not a postal code: no place, so the device's location is asked for.
    expect(detectWeather('weather in 3 days')?.place ?? null).toBeNull();
    expect((await geocode('98682'))?.name).toBe('Vancouver, Washington, United States');
    // The search knows a ZIP+4 by its five digits, and a full UK code by its first half.
    const zip4 = await geocode('20500-0001');
    expect(zip4?.latitude).toBe(38.9);
    // A ZIP+4 is American; the same five digits alone may be meant elsewhere.
    expect(zip4?.also).toBeUndefined();
    expect((await geocode('20500'))?.also).toHaveLength(1);
    expect((await geocode('sw1a 1aa'))?.latitude).toBe(51.5);
    expect((await geocode('SW1A1AA'))?.latitude).toBe(51.5);
    // A number used as a postal code in several countries: the others are named.
    expect((await geocode('8001'))?.also).toEqual([{ label: 'Zurich, Switzerland', ask: 'Zurich, Switzerland' }]);
    // Canadian codes aren't in the search: say so rather than "no such place".
    expect(await geocode('v6b 1a1')).toBeNull();
    expect((await getWeather({ place: 'v6b 1a1', day: 'now' })).markdown).toContain('Canadian postal codes');
  });

  it('names other sizeable places with the same name', async () => {
    geocoder();
    const portland = await geocode('portland');
    expect(portland?.latitude).toBe(45.5);
    // Indiana's Portland is too small to be the one meant.
    expect(portland?.also).toEqual([{ label: 'Portland, Maine, United States', ask: 'Portland, ME' }]);
    expect((await geocode('vancouver'))?.also).toEqual([{ label: 'Vancouver, Washington, United States', ask: 'Vancouver, WA' }]);
    // Asked with a state, or by postal code: no doubt left.
    expect((await geocode('portland, or'))?.also).toBeUndefined();
    expect((await geocode('98682'))?.also).toBeUndefined();

    mockFetch({
      'geocoding-api': (url: string) => Response.json({ results: PLACES[new URL(url).searchParams.get('name') ?? ''] }),
      'api.open-meteo.com': {
        current: { temperature_2m: 5, apparent_temperature: 3, relative_humidity_2m: 70, wind_speed_10m: 8, weather_code: 0 },
        current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' },
        daily: { time: ['2026-12-08'], weather_code: [0], temperature_2m_max: [9], temperature_2m_min: [1], precipitation_probability_max: [0] },
      },
    });
    const answer = await getWeather({ place: 'portland', day: 'now' });
    const note = `Not this one? There's also Portland, Maine, United States: ask for "weather in Portland, ME".`;
    expect(answer.card?.note).toBe(note);
    expect(answer.markdown).toContain(note);
  });

  it('says so when a place is unknown', async () => {
    mockFetch({ 'geocoding-api': { results: [] } });
    const a = await getWeather({ place: 'nowhereville', day: 'now' });
    expect(a.markdown).toContain("couldn't find a place");
    expect(a.card).toBeUndefined();
  });

  it('explains a busy service', async () => {
    mockFetch({ 'geocoding-api': () => new Response('{}', { status: 503 }) });
    await expect(getWeather({ place: 'oslo', day: 'now' })).rejects.toThrow('busy');
  });
});

describe('currency', () => {
  it('converts with the published rate', async () => {
    mockFetch({ 'api.frankfurter.dev': { amount: 1, base: 'USD', date: '2026-12-07', rates: { EUR: 0.92039 } } });
    const a = await getExchange({ amount: 100, from: 'USD', to: 'EUR' });
    expect(a.card?.headline).toBe('100 USD = 92.04 EUR');
    expect(a.markdown).toContain('2026-12-07');
  });
});

describe('dictionary', () => {
  it('lists meanings', async () => {
    mockFetch({
      dictionaryapi: [
        {
          word: 'lucid',
          phonetic: '/ˈluːsɪd/',
          meanings: [{ partOfSpeech: 'adjective', definitions: [{ definition: 'Clear.', example: 'a lucid account' }] }],
        },
      ],
    });
    const a = await getDefinition('lucid');
    expect(a.card?.rows).toEqual([{ label: 'adjective', value: 'Clear. — “a lucid account”' }]);
  });

  it('handles unknown words', async () => {
    mockFetch({});
    expect((await getDefinition('qwzx')).markdown).toContain("couldn't find");
  });
});

describe('wikipedia', () => {
  const pages = [
    { pageid: 1, index: 2, title: 'Analytical Engine', extract: 'The Analytical Engine was a proposed mechanical computer designed by Charles Babbage. Ada Lovelace wrote programs for it.', fullurl: 'https://en.wikipedia.org/wiki/Analytical_Engine' },
    { pageid: 2, index: 1, title: 'Ada Lovelace', extract: 'Augusta Ada King, Countess of Lovelace, was an English mathematician. She is chiefly known for her work on the Analytical Engine.', fullurl: 'https://en.wikipedia.org/wiki/Ada_Lovelace' },
    { pageid: 3, index: 3, title: 'Unrelated Band', extract: 'A rock band from Ohio.', fullurl: 'https://en.wikipedia.org/wiki/Unrelated_Band' },
  ];

  it('keeps relevant articles in search order', async () => {
    const calls = mockFetch({ 'en.wikipedia.org': { query: { pages } } });
    const ctx = await searchWikipedia('ada lovelace');
    expect(calls[0]).toContain('gsrsearch=ada+lovelace');
    expect(ctx.passages.map((p) => p.title)).toEqual(['Ada Lovelace', 'Analytical Engine']);
    expect(excerptAnswer(ctx)).toBe(
      '**Ada Lovelace**: Augusta Ada King, Countess of Lovelace, was an English mathematician. She is chiefly known for her work on the Analytical Engine.',
    );
  });

  it('feeds passages to the model with the question', () => {
    const turns = withContext(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Who was Ada Lovelace?' },
      ],
      [{ tool: 'wikipedia', query: 'ada lovelace', passages: [{ title: 'Ada Lovelace', text: 'A mathematician.', url: 'u' }] }],
    );
    expect(turns[0]).toEqual({ role: 'system', content: 'sys' });
    expect(turns[1]?.content).toContain('[1] Ada Lovelace\nA mathematician.');
    expect(turns[1]?.content.endsWith('Question: Who was Ada Lovelace?')).toBe(true);
  });
});

describe('wikipedia fallback', () => {
  it('fetches a summary by title when search is refused', async () => {
    const calls = mockFetch({
      'w/api.php': () => new Response('', { status: 429 }),
      'summary/Berlin_Wall_Fall': () => new Response('', { status: 404 }),
      'summary/Berlin_wall_fall': () => new Response('', { status: 404 }),
      'summary/Berlin_Wall': {
        type: 'standard',
        title: 'Berlin Wall',
        extract: 'The Berlin Wall was a guarded concrete barrier. It fell on 9 November 1989.',
        content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Berlin_Wall' } },
      },
    });
    const ctx = await searchWikipedia('berlin wall fall');
    expect(ctx.passages).toEqual([
      {
        title: 'Berlin Wall',
        text: 'The Berlin Wall was a guarded concrete barrier. It fell on 9 November 1989.',
        url: 'https://en.wikipedia.org/wiki/Berlin_Wall',
      },
    ]);
    expect(calls).toHaveLength(4);
  });

  it('reports the original problem when nothing is found', async () => {
    mockFetch({ 'w/api.php': () => new Response('', { status: 429 }) });
    await expect(searchWikipedia('zzqx')).rejects.toThrow('busy');
  });
});
