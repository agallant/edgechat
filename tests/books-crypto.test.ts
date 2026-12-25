import { afterEach, describe, expect, it, vi } from 'vitest';
import { authorAnswer, bookAnswer, detectBook, getBook, paperAnswer } from '../src/onebox/books';
import { cryptoAnswer, detectCrypto, getCrypto } from '../src/onebox/crypto';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

describe('detectBook', () => {
  it.each([
    ['books by Ursula K. Le Guin', { kind: 'by', author: 'ursula k. le guin' }],
    ['what books did Toni Morrison write?', { kind: 'by', author: 'toni morrison' }],
    ['list novels by Haruki Murakami', { kind: 'by', author: 'haruki murakami' }],
    ['book The Left Hand of Darkness', { kind: 'title', title: 'the left hand of darkness' }],
    ['find the book Dune', { kind: 'title', title: 'dune' }],
    ['look up a book called Piranesi', { kind: 'title', title: 'piranesi' }],
    ['look up ISBN 978-0-261-10334-4', { kind: 'isbn', isbn: '9780261103344' }],
    ['isbn 0261103342', { kind: 'isbn', isbn: '0261103342' }],
    ['doi 10.1038/nature14539', { kind: 'doi', doi: '10.1038/nature14539' }],
    ['https://doi.org/10.1145/3292500.3330701', { kind: 'doi', doi: '10.1145/3292500.3330701' }],
    ['cite 10.1371/journal.pone.0115253.', { kind: 'doi', doi: '10.1371/journal.pone.0115253' }],
    // Old Wiley suffixes have angle brackets; a closing parenthesis can belong to the DOI.
    ['doi 10.1002/1097-4679(197604)32:2<473::aid-jclp2270320258>3.0.co;2-6', { kind: 'doi', doi: '10.1002/1097-4679(197604)32:2<473::aid-jclp2270320258>3.0.co;2-6' }],
    ['10.1000/abc(12)', { kind: 'doi', doi: '10.1000/abc(12)' }],
    ['find the book A Tale of Two Cities', { kind: 'title', title: 'a tale of two cities' }],
    ['look up a book called A Wizard of Earthsea', { kind: 'title', title: 'a wizard of earthsea' }],
    ['find the book On the Road', { kind: 'title', title: 'on the road' }],
    ['look up a book called On Chesil Beach', { kind: 'title', title: 'on chesil beach' }],
  ])('"%s"', (q, intent) => {
    expect(detectBook(q)).toEqual(intent);
  });

  it.each([
    'book a table for two',
    'book me a flight to Rome',
    'books by you',
    'is 9780261103344 a valid ISBN',
    'what does this paper (doi 10.1038/nature14539) say about deep learning',
    'recommend books about space',
    'book club ideas',
  ])('leaves "%s" alone', (q) => {
    expect(detectBook(q)).toBeNull();
  });

  it('routes books before Weather, and keeps each switch to its own service', () => {
    expect(route('book The Weather Machine', DEFAULT_TOOLS)).toEqual({ tool: 'books', intent: { kind: 'title', title: 'the weather machine' } });
    // Off, a book question goes to the model, not to a Wikipedia search.
    expect(route('what are books by Toni Morrison?', { ...DEFAULT_TOOLS, books: false })).toBeNull();
    expect(route('book The Weather Machine', { ...DEFAULT_TOOLS, books: false, papers: false })).toBeNull();
    expect(route('find the book The Weather Machine', { ...DEFAULT_TOOLS, books: false })).toBeNull();
    expect(route('doi 10.1038/nature14539', { ...DEFAULT_TOOLS, papers: false })).toBeNull();
    expect(route('doi 10.1038/nature14539', { ...DEFAULT_TOOLS, books: false })?.tool).toBe('books');
    expect(route('books by Ursula K. Le Guin', { ...DEFAULT_TOOLS, papers: false })?.tool).toBe('books');
  });

  it('keeps the ISBN check on the device', () => {
    expect(route('is 9780261103344 a valid ISBN', DEFAULT_TOOLS)?.tool).toBe('numbers');
    expect(route('books by Ursula K. Le Guin', DEFAULT_TOOLS)?.tool).toBe('books');
    expect(route('books by Ursula K. Le Guin', { ...DEFAULT_TOOLS, books: false })?.tool).not.toBe('books');
  });
});

describe('book answers', () => {
  it('describes a book', () => {
    const a = bookAnswer({ key: '/works/OL27482W', title: 'The Hobbit', author_name: ['J.R.R. Tolkien'], first_publish_year: 1937, edition_count: 483, number_of_pages_median: 310 });
    expect(a.card?.headline).toBe('The Hobbit');
    expect(a.card?.rows).toContainEqual({ label: 'First published', value: '1937' });
    expect(a.sources?.[0]?.url).toBe('https://openlibrary.org/works/OL27482W');
  });

  it('lists an author’s own books once each, not books about them', () => {
    const a = authorAnswer('ursula k le guin', [
      { key: '/works/1', title: 'A Wizard of Earthsea', author_name: ['Ursula K. Le Guin'], first_publish_year: 1968 },
      { key: '/works/2', title: 'A wizard of Earthsea', author_name: ['Ursula K. Le Guin'], first_publish_year: 1971 },
      { key: '/works/3', title: 'Le Guin: a study', author_name: ['Someone Else'] },
      { key: '/works/4', title: 'The Dispossessed', author_name: ['Ursula K. Le Guin'], first_publish_year: 1974 },
    ]);
    expect(a.card?.headline).toBe('Ursula K. Le Guin');
    expect(a.card?.rows?.map((r) => r.value)).toEqual(['A Wizard of Earthsea', 'The Dispossessed']);
  });

  it('cites a paper', () => {
    const a = paperAnswer(
      {
        title: ['Deep learning'],
        author: [{ given: 'Yann', family: 'LeCun' }, { given: 'Yoshua', family: 'Bengio' }, { given: 'Geoffrey', family: 'Hinton' }],
        'container-title': ['Nature'],
        issued: { 'date-parts': [[2015, 5, 27]] },
        volume: '521',
        issue: '7553',
        page: '436-444',
        publisher: 'Springer',
        'is-referenced-by-count': 50000,
      },
      '10.1038/nature14539',
    );
    expect(a.card?.headline).toBe('Deep learning');
    expect(a.card?.sub).toBe('Yann LeCun, Yoshua Bengio, Geoffrey Hinton');
    expect(a.markdown).toContain('LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. *Nature*, 521(7553), 436-444. https://doi.org/10.1038/nature14539');
  });

  it("keeps a title's words and drops its markup", () => {
    expect(paperAnswer({ title: ['The <i>E. coli</i> genome'] }, '10.1/x').card?.headline).toBe('The E. coli genome');
    expect(paperAnswer({ title: ['<scr<script>ipt>alert(1)</script>'] }, '10.1/x').card?.headline).not.toMatch(/[<>]/);
    expect(paperAnswer({ title: ['<b></b>'] }, '10.1/x').card?.headline).toBe('10.1/x');
    // A comparison sign isn't markup: the rest of the title stays.
    expect(paperAnswer({ title: ['p < 0.05 improves recovery'] }, '10.1/x').card?.headline).toBe('p ＜ 0.05 improves recovery');
    expect(paperAnswer({ title: ['Effects of <i>x</i> > 2'] }, '10.1/x').card?.headline).toBe('Effects of x ＞ 2');
    expect(paperAnswer({ title: ['x<y and z>0 improves recovery'] }, '10.1/x').card?.headline).toBe('x＜y and z＞0 improves recovery');
    expect(paperAnswer({ title: ['a<b>c'] }, '10.1/x').card?.headline).toBe('ac');
    expect(paperAnswer({ title: ['<jats:italic>E. coli</jats:italic> in H<sub>2</sub>O'] }, '10.1/x').card?.headline).toBe('E. coli in H2O');
    expect(paperAnswer({ title: ['<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:mi>k</mml:mi></mml:math>-means'] }, '10.1/x').card?.headline).toBe('k-means');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends only the DOI, and says so when Crossref lacks it', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return new Response('', { status: 404 });
    });
    const a = await getBook({ kind: 'doi', doi: '10.5555/missing' });
    expect(calls).toEqual(['https://api.crossref.org/works/10.5555/missing']);
    expect(a.markdown).toContain('no record of DOI 10.5555/missing');
  });

  it('keeps books whose titles are in other scripts', () => {
    const a = authorAnswer('刘慈欣', [
      { key: '/works/1', title: '三体', author_name: ['刘慈欣'] },
      { key: '/works/2', title: '球状闪电', author_name: ['刘慈欣'] },
      { key: '/works/3', title: '流浪地球', author_name: ['刘慈欣'] },
      { key: '/works/4', title: 'Unrelated', author_name: ['Someone Else'] },
    ]);
    expect(a.card?.rows?.map((r) => r.value)).toEqual(['三体', '球状闪电', '流浪地球']);
  });

  it('picks the most-published match for a title', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ docs: [{ key: '/works/a', title: 'Dune (study guide)', edition_count: 2 }, { key: '/works/b', title: 'Dune', author_name: ['Frank Herbert'], edition_count: 120 }] }),
    );
    expect((await getBook({ kind: 'title', title: 'dune' })).card?.headline).toBe('Dune');
  });
});

describe('detectCrypto', () => {
  it.each([
    ['bitcoin price', { coin: 'bitcoin', vs: 'usd', amount: 1 }],
    ["what's the price of ethereum in euros?", { coin: 'ethereum', vs: 'eur', amount: 1 }],
    ['BTC price in GBP', { coin: 'bitcoin', vs: 'gbp', amount: 1 }],
    ['how much is dogecoin worth', { coin: 'dogecoin', vs: 'usd', amount: 1 }],
    ['0.5 eth in eur', { coin: 'ethereum', vs: 'eur', amount: 0.5 }],
    ['convert 2 sol to usd', { coin: 'solana', vs: 'usd', amount: 2 }],
    ['ada price today', { coin: 'cardano', vs: 'usd', amount: 1 }],
    ['1,000 doge to usd', { coin: 'dogecoin', vs: 'usd', amount: 1000 }],
    ['0,5 btc in eur', { coin: 'bitcoin', vs: 'eur', amount: 0.5 }],
    ['12,345.6 doge to usd', { coin: 'dogecoin', vs: 'usd', amount: 12345.6 }],
  ])('"%s"', (q, intent) => {
    expect(detectCrypto(q)).toEqual(intent);
  });

  it.each(['who was ada lovelace', 'what is bitcoin', 'should I buy bitcoin', 'price of milk', 'bitcoin mining explained'])('leaves "%s" alone', (q) => {
    expect(detectCrypto(q)).toBeNull();
  });

  it('routes before exchange rates', () => {
    expect(route('0.5 btc to usd', DEFAULT_TOOLS)?.tool).toBe('crypto');
    expect(route('100 usd to eur', DEFAULT_TOOLS)?.tool).toBe('currency');
    expect(route('bitcoin price', { ...DEFAULT_TOOLS, crypto: false })).toBeNull();
  });
});

describe('crypto answers', () => {
  it('prices an amount with the 24-hour change', () => {
    const a = cryptoAnswer({ coin: 'ethereum', vs: 'eur', amount: 0.5 }, { ethereum: { eur: 1479.66, eur_24h_change: -2.345 } });
    expect(a.card?.headline).toBe('€739.83');
    expect(a.card?.lead).toBe('0.5 ETH =');
    expect(a.card?.sub).toContain('▼ 2.3% in 24 h');
    expect(a.card?.rows).toEqual([{ label: '1 ETH', value: '€1,479.66' }]);
  });

  it('keeps small prices readable', () => {
    expect(cryptoAnswer({ coin: 'shiba-inu', vs: 'usd', amount: 1 }, { 'shiba-inu': { usd: 0.00001234 } }).card?.headline).toBe('$0.00001234');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends only the coin and currency', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return Response.json({ bitcoin: { usd: 49471 } });
    });
    const a = await getCrypto({ coin: 'bitcoin', vs: 'usd', amount: 1 });
    const u = new URL(calls[0] ?? '');
    expect(u.searchParams.get('ids')).toBe('bitcoin');
    expect(u.searchParams.get('vs_currencies')).toBe('usd');
    expect(a.card?.headline).toBe('$49,471.00');
  });
});
