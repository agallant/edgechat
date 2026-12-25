import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayAnswer, detectHolidays, getHolidays, listAnswer, nextAnswer, prepare } from '../src/onebox/holidays';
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

  it('keeps a year on next-holiday questions, and refuses a past one', () => {
    expect(d('next bank holiday in the UK next year')).toEqual({ kind: 'next', country: 'GB', year: 2027 });
    expect(d('next public holiday in Canada in 2028')).toEqual({ kind: 'next', country: 'CA', year: 2028 });
    expect(d('next public holiday in Canada in 2025')).toBeNull();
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

const h = (date: string, name: string, extra: Partial<{ localName: string; global: boolean; counties: string[]; types: string[] }> = {}) => ({
  date,
  name,
  localName: extra.localName ?? name,
  global: extra.global ?? true,
  counties: extra.counties ?? null,
  types: extra.types ?? ['Public'],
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

  it('mentions every sooner regional holiday', () => {
    const a = nextAnswer('ES', [h('2026-12-26', 'St Stephen', { global: false }), h('2026-12-28', 'Innocents', { global: false }), h('2027-01-01', "New Year's Day")], NOW);
    expect(a.card?.headline).toBe("New Year's Day");
    expect(a.card?.note).toMatch(/^St Stephen \(.+\), Innocents \(.+\) come first, in some regions only\.$/);
  });

  it('starts from a later year that was asked for', () => {
    const a = nextAnswer('GB', [h('2026-12-25', 'Christmas Day'), h('2027-01-01', "New Year's Day")], NOW, new Date(2027, 0, 1, 12));
    expect(a.card?.headline).toBe("New Year's Day");
    expect(a.card?.sub).toContain('in 8 days');
  });

  it('keeps the national copy of a holiday listed twice', () => {
    const list = [h('2026-10-12', 'Columbus Day', { global: false, counties: ['US-AL'] }), h('2026-10-12', 'Columbus Day')];
    expect(dayAnswer('US', 'today', list, new Date('2026-10-12T10:00:00')).card?.headline).toBe('Yes: Columbus Day');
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

describe('prepare', () => {
  it('keeps only days off', () => {
    const list = prepare([h('2026-02-14', "Valentine's Day", { types: ['Observance'] }), h('2026-12-25', 'Christmas Day', { types: ['Public', 'Bank'] })]);
    expect(list.map((x) => x.name)).toEqual(['Christmas Day']);
  });

  it('counts a holiday in every region as national', () => {
    const uk = ['GB-ENG', 'GB-NIR', 'GB-SCT', 'GB-WLS'];
    const list = prepare([
      h('2027-01-01', "New Year's Day", { global: false, counties: uk }),
      h('2027-01-04', '2 January', { global: false, counties: ['GB-SCT'] }),
      h('2027-03-17', "St Patrick's Day", { global: false, counties: ['GB-NIR'] }),
      h('2027-08-30', 'Summer Bank Holiday', { global: false, counties: ['GB-ENG', 'GB-NIR', 'GB-WLS'] }),
    ]);
    expect(list.map((x) => x.global)).toEqual([true, false, false, false]);
  });

  it('needs several regional sets to know what every region is', () => {
    expect(prepare([h('2027-05-01', 'Local Day', { global: false, counties: ['XX-A', 'XX-B'] })])[0]?.global).toBe(false);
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

  it.each([404, 204])('says so when a country has no data (%i)', async (status) => {
    vi.stubGlobal('fetch', async () => new Response(null, { status }));
    const a = await getHolidays({ kind: 'list', country: 'AQ', year: 2027 }, NOW);
    expect(a.markdown).toContain('no public holiday data for Antarctica');
  });

  it('reports a failed lookup of next year when it was needed', async () => {
    const late = new Date('2026-12-31T10:00:00');
    vi.stubGlobal('fetch', async (url: string) => (url.includes('/2027/') ? new Response('', { status: 503 }) : Response.json([h('2026-12-25', 'Christmas Day')])));
    await expect(getHolidays({ kind: 'next', country: 'GB', year: 2026 }, late)).rejects.toThrow('busy');
  });

  it('gets by without next year when this year has one left', async () => {
    vi.stubGlobal('fetch', async (url: string) => (url.includes('/2027/') ? new Response('', { status: 503 }) : Response.json([h('2026-12-25', 'Christmas Day')])));
    expect((await getHolidays({ kind: 'next', country: 'GB', year: 2026 }, NOW)).card?.headline).toBe('Christmas Day');
  });
});
