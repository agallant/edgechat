import { afterEach, describe, expect, it, vi } from 'vitest';
import { bestStatements, detectFact, formatQuantity, formatTime, getFact, NoFact, yearsBetween } from '../src/onebox/facts';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

describe('detectFact', () => {
  it.each([
    ['What is the population of France?', 'population', 'france'],
    ['population of new york city', 'population', 'new york city'],
    ['how many people live in Tokyo', 'population', 'tokyo'],
    ["Japan's population", 'population', 'japan'],
    ['capital of Australia', 'capital', 'australia'],
    ["what's the capital city of Peru", 'capital', 'peru'],
    ['how tall is the Eiffel Tower', 'height', 'eiffel tower'],
    ['how high is Mount Everest?', 'elevation', 'mount everest'],
    ['how big is Texas', 'area', 'texas'],
    ['how long is the Nile', 'length', 'nile'],
    ['what currency does Peru use', 'currency', 'peru'],
    ['official languages of Switzerland', 'language', 'switzerland'],
    ['what languages are spoken in Belgium', 'language', 'belgium'],
    ['who is the president of France', 'head of state', 'france'],
    ['who is the prime minister of Japan right now', 'head of government', 'japan'],
    ['who is the mayor of Paris', 'head of government', 'paris'],
    ['when was Ada Lovelace born', 'born', 'ada lovelace'],
    ['how old is Dolly Parton', 'age', 'dolly parton'],
    ['when did Isaac Newton die', 'died', 'isaac newton'],
    ['when was Google founded', 'founded', 'google'],
    ['who founded Wikipedia', 'founder', 'wikipedia'],
    ['who is the CEO of Apple', 'ceo', 'apple'],
    ['where is Nintendo headquartered', 'headquarters', 'nintendo'],
    ['who wrote The Hobbit', 'author', 'the hobbit'],
    ['who directed Spirited Away', 'director', 'spirited away'],
    ['calling code for Brazil', 'calling code', 'brazil'],
    ['what continent is Egypt in', 'continent', 'egypt'],
    ['can you tell me the population of Canada', 'population', 'canada'],
  ])('"%s" asks for %s of %s', (q, fact, subject) => {
    expect(detectFact(q)).toEqual({ fact, subject });
  });

  it.each([
    'who wrote this',
    'who wrote this poem',
    'how old is my cat',
    'how tall are you',
    'what is the population of 5 cities combined',
    'write a story about the capital of France',
    'what causes population growth',
    'hello',
  ])('leaves "%s" alone', (q) => {
    expect(detectFact(q)).toBeNull();
  });

  it('routes with the lookup to fall back to, and only with Wikidata on', () => {
    expect(route('population of France', DEFAULT_TOOLS)).toEqual({
      tool: 'facts',
      intent: { fact: 'population', subject: 'france' },
      fallback: 'population of france',
    });
    expect(route('population of France', { ...DEFAULT_TOOLS, wikipedia: false })).toMatchObject({ tool: 'facts', fallback: null });
    expect(route('what is the population of France', { ...DEFAULT_TOOLS, wikidata: false })?.tool).toBe('wikipedia');
    // Asked of the user's own notes: not sent to Wikidata.
    expect(route('who wrote The Hobbit according to my notes?', DEFAULT_TOOLS)?.tool).not.toBe('facts');
    expect(route('notes: population of France', DEFAULT_TOOLS)?.tool).not.toBe('facts');
  });
});

describe('formatting', () => {
  it('formats quantities with units', () => {
    expect(formatQuantity({ amount: '+8848.86', unit: 'http://www.wikidata.org/entity/Q11573' })).toBe('8,849 m (29,032 ft)');
    expect(formatQuantity({ amount: '+643801', unit: 'http://www.wikidata.org/entity/Q712226' })).toBe('643,801 km² (248,573 sq mi)');
    expect(formatQuantity({ amount: '+42', unit: '1' })).toBe('42');
  });

  it('formats times at their precision', () => {
    expect(formatTime({ time: '+1815-12-10T00:00:00Z', precision: 11 })).toBe('10 December 1815');
    expect(formatTime({ time: '+1804-05-00T00:00:00Z', precision: 10 })).toBe('May 1804');
    expect(formatTime({ time: '+1998-00-00T00:00:00Z', precision: 9 })).toBe('1998');
    expect(formatTime({ time: '-0500-00-00T00:00:00Z', precision: 9 })).toBe('500 BC');
    expect(formatTime({ time: '+1201-00-00T00:00:00Z', precision: 7 })).toBe('the 13th century');
  });

  it('counts whole years', () => {
    const born = { time: '+1946-01-19T00:00:00Z', precision: 11 };
    expect(yearsBetween(born, new Date(2026, 0, 18))).toBe(79);
    expect(yearsBetween(born, new Date(2026, 0, 19))).toBe(80);
    expect(yearsBetween({ time: '+1815-12-10T00:00:00Z', precision: 11 }, { time: '+1852-11-27T00:00:00Z', precision: 11 })).toBe(36);
    expect(yearsBetween({ time: '+1815-00-00T00:00:00Z', precision: 9 }, new Date())).toBeNull();
  });
});

const item = (id: string) => ({ type: 'wikibase-entityid', value: { id } });
const qty = (amount: string) => ({ type: 'quantity', value: { amount, unit: '1' } });
const when = (time: string) => [{ datavalue: { type: 'time', value: { time, precision: 9 } } }];
const st = (datavalue: unknown, extra: Record<string, unknown> = {}) => ({ rank: 'normal', mainsnak: { snaktype: 'value', datavalue }, ...extra });

describe('bestStatements', () => {
  it('takes the latest value, never a deprecated one', () => {
    const list = [
      st(qty('+60000000'), { qualifiers: { P585: when('+2010-01-01T00:00:00Z') } }),
      st(qty('+68000000'), { qualifiers: { P585: when('+2024-01-01T00:00:00Z') } }),
      st(qty('+99'), { rank: 'deprecated', qualifiers: { P585: when('+2025-01-01T00:00:00Z') } }),
      st(qty('+66000000'), { qualifiers: { P585: when('+2020-01-01T00:00:00Z') } }),
    ];
    expect(bestStatements(list as never, false).map((s) => (s.mainsnak?.datavalue?.value as { amount: string }).amount)).toEqual(['+68000000']);
  });

  it('keeps only statements current today: started and not yet ended', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    const when = (time: string) => [{ datavalue: { type: 'time', value: { time, precision: 11 } } }];
    const ceo = [
      st(item('Q1'), { qualifiers: { P580: when('+2015-01-01T00:00:00Z'), P582: when('+2027-01-01T00:00:00Z') } }),
      st(item('Q2'), { qualifiers: { P580: when('+2027-01-01T00:00:00Z') } }),
    ];
    const ids = (l: unknown[]) => (l as { mainsnak: { datavalue: { value: { id: string } } } }[]).map((s) => s.mainsnak.datavalue.value.id);
    expect(ids(bestStatements(ceo as never, false, now))).toEqual(['Q1']);
    expect(ids(bestStatements(ceo as never, false, new Date('2027-02-01T00:00:00Z')))).toEqual(['Q2']);
    // Only a former value, preferred or not: nothing to show, so the question is looked up.
    const former = [st(item('Q3'), { rank: 'preferred', qualifiers: { P582: when('+2020-01-01T00:00:00Z') } }), st(item('Q4'), { qualifiers: { P582: when('+2010-01-01T00:00:00Z') } })];
    expect(bestStatements(former as never, false, now)).toEqual([]);
    // A current normal statement is kept when the preferred one has ended.
    expect(ids(bestStatements([former[0], st(item('Q5'))] as never, false, now))).toEqual(['Q5']);
  });

  it('treats a start or end known only to this year or month as unknown, so it is looked up', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    const at = (time: string, precision: number) => [{ datavalue: { type: 'time', value: { time, precision } } }];
    const pick = (q: Record<string, unknown>) => bestStatements([st(item('Q1'), { qualifiers: q })] as never, false, now).length;
    expect(pick({ P582: at('+2026-00-00T00:00:00Z', 9) })).toBe(0);
    expect(pick({ P580: at('+2026-00-00T00:00:00Z', 9) })).toBe(0);
    expect(pick({ P580: at('+2026-12-00T00:00:00Z', 10) })).toBe(0);
    expect(pick({ P580: at('+2020-00-00T00:00:00Z', 8) })).toBe(0);
    // Earlier or later periods still count: started in 2025, or in November; ending in 2027.
    expect(pick({ P580: at('+2025-00-00T00:00:00Z', 9), P582: at('+2027-00-00T00:00:00Z', 9) })).toBe(1);
    expect(pick({ P580: at('+2026-11-00T00:00:00Z', 10) })).toBe(1);
    expect(pick({ P582: at('+2026-11-00T00:00:00Z', 10) })).toBe(0);
    expect(pick({ P582: at('+2026-12-00T00:00:00Z', 10) })).toBe(0);
    // A preferred value that may hold today isn't replaced by a normal-rank one; a former one is.
    const normal = st(item('Q2'));
    const preferredFrom = (time: string) => st(item('Q1'), { rank: 'preferred', qualifiers: { P580: at(time, 9) } });
    expect(bestStatements([preferredFrom('+2026-00-00T00:00:00Z'), normal] as never, false, now)).toEqual([]);
    const ended = st(item('Q1'), { rank: 'preferred', qualifiers: { P582: at('+2020-00-00T00:00:00Z', 9) } });
    expect(bestStatements([ended, normal] as never, false, now)).toEqual([normal]);
  });

  it('prefers preferred ones, and drops those that ended', () => {
    const list = [st(item('Q1')), st(item('Q2'), { rank: 'preferred' }), st(item('Q3'), { rank: 'preferred', qualifiers: { P582: when('+1999-01-01T00:00:00Z') } })];
    expect(bestStatements(list as never, true).map((s) => (s.mainsnak?.datavalue?.value as { id: string }).id)).toEqual(['Q2']);
  });
});

describe('getFact', () => {
  afterEach(() => vi.unstubAllGlobals());

  function wikidata(claims: Record<string, Record<string, unknown[]>>, hits = [{ id: 'Q142', label: 'France', description: 'country in Western Europe' }]) {
    const calls: URLSearchParams[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const p = new URL(url).searchParams;
      calls.push(p);
      if (p.get('action') === 'wbsearchentities') return Response.json({ search: hits });
      if (p.get('action') === 'wbgetclaims') {
        const prop = p.get('property') ?? '';
        return Response.json({ claims: { [prop]: claims[p.get('entity') ?? '']?.[prop] ?? [] } });
      }
      const ids = (p.get('ids') ?? '').split('|');
      return Response.json({ entities: Object.fromEntries(ids.map((id) => [id, { labels: { en: { value: `Label ${id}` } } }])) });
    });
    return calls;
  }

  it('answers a population with its year, sending only the subject and property', async () => {
    const calls = wikidata({ Q142: { P1082: [st(qty('+68373433'), { qualifiers: { P585: when('+2024-01-01T00:00:00Z') } })] } });
    const a = await getFact({ fact: 'population', subject: 'france' });
    expect(a.card?.headline).toBe('68.4 million');
    expect(a.card?.sub).toBe('68,373,433 (2024)');
    expect(a.card?.label).toBe('Wikidata · France');
    expect(a.sources?.[0]?.url).toBe('https://www.wikidata.org/wiki/Q142');
    expect(calls[0]?.get('search')).toBe('france');
    expect(calls[1]?.get('property')).toBe('P1082');
  });

  it('names a value that is the subject itself (Singapore’s capital) by the subject’s label', async () => {
    wikidata({ Q334: { P36: [st(item('Q334'))] } }, [{ id: 'Q334', label: 'Singapore' }] as never);
    expect((await getFact({ fact: 'capital', subject: 'singapore' })).card?.headline).toBe('Singapore');
  });

  it('says since when only from a start time', async () => {
    wikidata({ Q142: { P169: [st(item('Q7'), { qualifiers: { P585: when('+2024-01-01T00:00:00Z') } })] } });
    const a = await getFact({ fact: 'ceo', subject: 'apple' });
    expect(a.card?.headline).toBe('Label Q7');
    expect(a.card?.sub).toBeUndefined();
    wikidata({ Q142: { P169: [st(item('Q7'), { qualifiers: { P580: when('+2011-08-24T00:00:00Z') } })] } });
    expect((await getFact({ fact: 'ceo', subject: 'apple' })).card?.sub).toMatch(/^Since /);
  });

  it('names items by their labels', async () => {
    wikidata({ Q142: { P36: [st(item('Q90'))] } });
    expect((await getFact({ fact: 'capital', subject: 'france' })).card?.headline).toBe('Label Q90');
  });

  it('tries the next match when the first lacks the property', async () => {
    wikidata({ Q2: { P2044: [st({ type: 'quantity', value: { amount: '+8849', unit: 'http://www.wikidata.org/entity/Q11573' } })] } }, [
      { id: 'Q1', label: 'Everest (film)' },
      { id: 'Q2', label: 'Mount Everest' },
    ] as never);
    const a = await getFact({ fact: 'elevation', subject: 'everest' });
    expect(a.card?.label).toBe('Wikidata · Mount Everest');
    expect(a.card?.headline).toBe('8,849 m (29,032 ft)');
  });

  it('works out an age, or the age at death', async () => {
    const day = (time: string) => ({ type: 'time', value: { time, precision: 11 } });
    wikidata({ Q142: { P569: [st(day('+1815-12-10T00:00:00Z'))], P570: [st(day('+1852-11-27T00:00:00Z'))] } });
    expect((await getFact({ fact: 'age', subject: 'ada lovelace' })).card?.headline).toBe('Died at 36');
    wikidata({ Q142: { P569: [st(day('+1946-01-19T00:00:00Z'))] } });
    expect((await getFact({ fact: 'age', subject: 'dolly parton' }, new Date(2026, 11, 24))).card?.headline).toBe('80 years old');
  });

  it('throws NoFact when nothing has the property', async () => {
    wikidata({});
    await expect(getFact({ fact: 'population', subject: 'france' })).rejects.toBeInstanceOf(NoFact);
  });
});
