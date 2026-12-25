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
