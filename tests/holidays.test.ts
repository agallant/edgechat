import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayAnswer, detectHolidays, getHolidays, listAnswer, nextAnswer } from '../src/onebox/holidays';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

const NOW = new Date('2026-12-24T10:00:00');
const d = (s: string, home: string | null = 'US') => detectHolidays(s, NOW, home);

describe('detectHolidays', () => {
  it('reads a country and a year', () => {
    expect(d('public holidays in Japan 2027')).toEqual({
      kind: 'list',
      country: 'JP',
      year: 2027,
    });
    expect(d('What are the bank holidays in the UK?')).toEqual({
      kind: 'list',
      country: 'GB',
      year: 2026,
    });
    expect(d('holidays in Germany in 2025')).toEqual({
      kind: 'list',
      country: 'DE',
      year: 2025,
    });
    expect(d('uk bank holidays next year')).toEqual({
      kind: 'list',
      country: 'GB',
      year: 2027,
    });
    expect(d('french public holidays')).toEqual({
      kind: 'list',
      country: 'FR',
      year: 2026,
    });
    expect(d('list the national holidays of Brazil')).toEqual({
      kind: 'list',
      country: 'BR',
      year: 2026,
    });
  });

  it('uses the browser’s country when none is named', () => {
    expect(d('bank holidays 2027', 'GB')).toEqual({
      kind: 'list',
      country: 'GB',
      year: 2027,
    });
    expect(d('public holidays this year', 'NZ')).toEqual({
      kind: 'list',
      country: 'NZ',
      year: 2026,
    });
    expect(d('when is the next bank holiday', 'GB')).toEqual({
      kind: 'next',
      country: 'GB',
      year: 2026,
    });
    expect(d('bank holidays 2027', null)).toBeNull();
  });

  it('finds the next holiday', () => {
    expect(d('next holiday in Canada')).toEqual({
      kind: 'next',
      country: 'CA',
      year: 2026,
    });
    expect(d("what's the next public holiday in Ireland")).toEqual({
      kind: 'next',
      country: 'IE',
      year: 2026,
    });
    expect(d('next bank holiday in the UK')).toEqual({
      kind: 'next',
      country: 'GB',
      year: 2026,
    });
  });

  it('checks today and tomorrow', () => {
    expect(d('is today a public holiday in France')).toEqual({ kind: 'today', country: 'FR', year: 2026 });
    expect(d('Is tomorrow a bank holiday?', 'GB')).toEqual({ kind: 'tomorrow', country: 'GB', year: 2026 });
    expect(d('is tomorrow a holiday')).toBeNull();
  });

  it('leaves trips and general questions to the model', () => {
    expect(d('holidays in Spain')).toBeNull();
    expect(d('my next holiday')).toBeNull();
    expect(d('next holiday')).toBeNull();
    expect(d('ideas for holidays in Italy with kids')).toBeNull();
    expect(d('why do we have bank holidays')).toBeNull();
    expect(d('public holidays in Narnia')).toBeNull();
    expect(d('write a poem about holidays')).toBeNull();
  });

  it('is routed only with Public holidays on', () => {
    expect(route('public holidays in Japan 2027', DEFAULT_TOOLS, NOW)).toEqual({
      tool: 'holidays',
      intent: { kind: 'list', country: 'JP', year: 2027 },
    });
    expect(route('public holidays in Japan 2027', { ...DEFAULT_TOOLS, holidays: false }, NOW)).toBeNull();
  });
});

const h = (date: string, name: string, extra: Partial<{ localName: string; global: boolean }> = {}) => ({
  date,
  name,
  localName: extra.localName ?? name,
  global: extra.global ?? true,
  counties: null,
  types: ['Public'],
});

describe('answers', () => {
  it('lists a year, with local names and regional ones marked', () => {
    const a = listAnswer(
      'JP',
      2027,
      [h('2027-01-01', "New Year's Day", { localName: '元日' }), h('2027-02-11', 'Foundation Day'), h('2027-03-01', 'Regional Day', { global: false })],
      NOW,
    );
    expect(a.tool).toBe('holidays');
    expect(a.card?.headline).toBe('2 national holidays');
    expect(a.card?.rows).toHaveLength(3);
    expect(a.card?.rows?.[0]?.value).toBe("New Year's Day (元日)");
    expect(a.card?.rows?.[2]?.value).toBe('Regional Day · some regions');
    expect(a.markdown).toContain('Public holidays in Japan, 2027');
    expect(a.sources?.[0]?.url).toBe('https://date.nager.at');
  });

  it('shows duplicates once', () => {
    const a = listAnswer('DE', 2026, [h('2026-10-31', 'Reformation Day', { global: false }), h('2026-10-31', 'Reformation Day', { global: false })], NOW);
    expect(a.card?.rows).toHaveLength(1);
  });

  it('picks the next national holiday and counts the days', () => {
    const a = nextAnswer(
      'GB',
      [h('2026-05-04', 'Early May'), h('2026-12-25', 'Christmas Day'), h('2026-12-28', 'Boxing Day'), h('2027-01-01', "New Year's Day")],
      NOW,
    );
    expect(a.card?.headline).toBe('Christmas Day');
    expect(a.card?.sub).toContain('tomorrow');
    expect(a.card?.rows?.map((r) => r.value)).toEqual(['Boxing Day', "New Year's Day"]);
  });

  it('prefers local names in English-speaking countries', () => {
    const a = nextAnswer('GB', [h('2026-12-28', "St. Stephen's Day", { localName: 'Boxing Day' })], NOW);
    expect(a.card?.headline).toBe("Boxing Day (St. Stephen's Day)");
  });

  it('mentions a sooner regional holiday', () => {
    const a = nextAnswer('ES', [h('2026-12-26', 'St Stephen', { global: false }), h('2027-01-01', "New Year's Day")], NOW);
    expect(a.card?.headline).toBe("New Year's Day");
    expect(a.card?.note).toContain('St Stephen');
  });
});

describe('dayAnswer', () => {
  it('says yes, regional or no', () => {
    const list = [h('2026-12-25', 'Christmas Day'), h('2026-12-26', 'St Stephen', { global: false })];
    expect(dayAnswer('DE', 'tomorrow', list, new Date('2026-12-25T10:00:00')).card?.headline).toBe('Yes: Christmas Day');
    expect(dayAnswer('DE', 'today', list, new Date('2026-12-26T10:00:00')).card?.headline).toBe('In some regions: St Stephen');
    expect(dayAnswer('DE', 'today', list, NOW).markdown).toContain("isn't a public holiday in Germany");
  });
});

describe('getHolidays', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends only the country and year', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return Response.json([h('2027-01-01', "New Year's Day")]);
    });
    const a = await getHolidays({ kind: 'list', country: 'JP', year: 2027 }, NOW);
    expect(calls).toEqual(['https://date.nager.at/api/v3/PublicHolidays/2027/JP']);
    expect(a.card?.headline).toBe('1 national holiday');
  });

  it('says so when a country has no data', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    const a = await getHolidays({ kind: 'list', country: 'AQ', year: 2027 }, NOW);
    expect(a.markdown).toContain('no public holiday data for Antarctica');
  });
});
