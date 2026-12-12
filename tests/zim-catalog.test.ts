import { describe, expect, it } from 'vitest';
import { CATALOG, catalogUrl, checkedDownloadUrl, downloadUrl, entryKey, parseCatalogFeed } from '../src/zim/catalog';
import { parseDownloads } from '../src/zim/collections';

const entry = (name: string, flavour: string, date: string, href: string, length = '23322624') => `
  <entry>
    <name>${name}</name>
    <flavour>${flavour}</flavour>
    <articleCount>43239</articleCount>
    <dc:issued>${date}T00:00:00Z</dc:issued>
    <link type="text/html" href="https://browse.library.kiwix.org/content/${name}_${flavour}" />
    <link rel="http://opds-spec.org/acquisition/open-access" type="application/x-zim" href="${href}" length="${length}" />
  </entry>`;

const feed = (...entries: string[]) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.join('')}</feed>`;

describe('Kiwix catalog', () => {
  it('picks the newest file of the wanted flavour', () => {
    const xml = feed(
      entry('wikipedia_en_chemistry', 'maxi', '2026-10-15', 'https://download.kiwix.org/zim/wikipedia/wikipedia_en_chemistry_maxi_2026-10.zim.meta4'),
      entry('wikipedia_en_chemistry', 'mini', '2026-06-01', 'https://download.kiwix.org/zim/wikipedia/wikipedia_en_chemistry_mini_2026-06.zim.meta4'),
      entry('wikipedia_en_chemistry', 'mini', '2026-10-15', 'https://lb.download.kiwix.org/zim/wikipedia/wikipedia_en_chemistry_mini_2026-10.zim.meta4'),
    );
    const f = parseCatalogFeed(xml, { name: 'wikipedia_en_chemistry', flavour: 'mini' });
    expect(f).toEqual({
      file: 'wikipedia/wikipedia_en_chemistry_mini_2026-10.zim',
      bytes: 23322624,
      date: '2026-10-15',
      articles: 43239,
      page: 'https://browse.library.kiwix.org/content/wikipedia_en_chemistry_mini',
    });
    expect(downloadUrl(f!)).toBe('https://mirror.download.kiwix.org/zim/wikipedia/wikipedia_en_chemistry_mini_2026-10.zim');
  });

  it('only accepts downloads from Kiwix, of ZIM files with plain names', () => {
    for (const href of [
      'https://evil.example/zim/wikipedia/x.zim',
      'https://download.kiwix.org.evil.example/zim/x.zim',
      'https://download.kiwix.org/zim/../../etc/passwd.zim',
      'https://download.kiwix.org/zim/../x.zim',
      'http://download.kiwix.org/zim/wikipedia/x.zim',
      'https://download.kiwix.org/zim/wikipedia/x.exe',
    ]) {
      expect(parseCatalogFeed(feed(entry('w', 'mini', '2026-01-01', href)), { name: 'w', flavour: 'mini' })).toBeNull();
    }
    expect(parseCatalogFeed('not xml at all', { name: 'w', flavour: 'mini' })).toBeNull();
  });

  it('has a unique key and a catalog query for every suggestion', () => {
    const keys = CATALOG.map(entryKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(catalogUrl(CATALOG[0]!)).toBe('https://opds.library.kiwix.org/catalog/v2/entries?name=wikipedia_en_chemistry&count=20');
  });
});

describe('download addresses', () => {
  it('accepts only ZIM files on Kiwix’s download server', () => {
    const ok = 'https://mirror.download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim';
    expect(checkedDownloadUrl(ok)).toBe(ok);
    for (const bad of [
      'https://evil.example/zim/wikipedia/x.zim',
      'http://mirror.download.kiwix.org/zim/x.zim',
      'https://mirror.download.kiwix.org.evil.example/zim/x.zim',
      'https://user@mirror.download.kiwix.org/zim/x.zim',
      'https://mirror.download.kiwix.org/zim/x.zim?redirect=https://evil.example',
      'https://mirror.download.kiwix.org/zim/a/b/x.zim',
      'https://mirror.download.kiwix.org/zim/x..zim',
      'https://mirror.download.kiwix.org/other/x.zim',
      'https://mirror.download.kiwix.org/zim/x.html',
      'not a url',
    ]) {
      expect(checkedDownloadUrl(bad), bad).toBeNull();
    }
  });
});

describe('unfinished downloads', () => {
  it('keeps well-formed entries from Kiwix’s server and drops the rest', () => {
    const good = {
      id: 'a',
      file: 'a.zim',
      key: 'wikipedia_en_top_mini',
      title: 'Best of Wikipedia',
      url: 'https://mirror.download.kiwix.org/zim/wikipedia/wikipedia_en_top_mini_2026-09.zim',
      size: 10,
      done: 5,
    };
    expect(parseDownloads(JSON.stringify([good, { ...good, url: 'https://evil.example/x.zim' }, { ...good, file: '../x.zim' }, 7]))).toEqual([good]);
    expect(parseDownloads('nope')).toEqual([]);
  });
});
