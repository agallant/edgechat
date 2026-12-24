import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { memorySource, ZimArchive } from '../src/zim/archive';
import { buildIndex, searchIndex, stem, tokenize } from '../src/zim/fulltext';
import { deleteIndex, lookup, readMeta, saveIndex } from '../src/zim/fulltext-store';
import { searchCollections, type SearchTarget } from '../src/zim/search';
import { buildZim, html, type Item } from './zim-fixture';

const items: Item[] = [
  { ns: 'C', path: 'Telephone', title: 'Telephone', mime: 'text/html', content: html('Telephone', '<p>A telephone carries speech over distance. Alexander Graham Bell patented it in 1876.</p>') },
  { ns: 'C', path: 'Sahara', title: 'Sahara', mime: 'text/html', content: html('Sahara', '<p>The Sahara is the largest hot desert in the world, covering much of North Africa.</p>') },
  { ns: 'C', path: 'Antarctica', title: 'Antarctica', mime: 'text/html', content: html('Antarctica', '<p>Antarctica is the coldest continent and the largest desert of all, being very dry.</p>') },
  { ns: 'C', path: 'Desert', title: 'Desert', mime: 'text/html', content: html('Desert', '<p>A desert is a barren area of landscape where little precipitation occurs.</p>') },
  { ns: 'C', path: 'Mount_Everest', title: 'Mount Everest', mime: 'text/html', content: html('Mount Everest', '<p>Mount Everest is Earth’s highest mountain above sea level, in the Himalayas.</p>') },
  { ns: 'C', path: 'Everest', to: 'Mount_Everest' },
  { ns: 'C', path: 'logo.png', title: 'logo.png', mime: 'image/png', content: 'PNG' },
  { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny Wikipedia' },
];

const archive = () => ZimArchive.open(memorySource(buildZim(items)));

describe('words', () => {
  it('folds, drops stop words and stems plurals', () => {
    expect(tokenize('What are the largest Deserts in the WORLD?')).toEqual(['largest', 'desert', 'world']);
    expect(tokenize('Countries, boxes and églises')).toEqual(['country', 'box', 'eglise']);
    expect(stem('glass')).toBe('glass');
    expect(stem('virus')).toBe('virus');
    expect(stem('volcanoes')).toBe('volcano');
  });
});

describe('building and searching an index', () => {
  it('indexes HTML articles by title and opening, not redirects or images', async () => {
    const a = await archive();
    const progress: number[] = [];
    const built = await buildIndex(a, { onProgress: (p) => progress.push(p.done) });
    expect(built.articles).toBe(5);
    expect(built.postings.has('png')).toBe(false);
    expect(progress.at(-1)).toBe(a.header.entryCount);
    // "desert" is in one title and two openings: the title posting has its low bit set.
    const desert = built.postings.get('desert')!;
    expect(desert.filter((v) => v & 1)).toHaveLength(1);
    expect(desert).toHaveLength(3);
  });

  it('ranks articles that answer a question without naming them', async () => {
    const a = await archive();
    const built = await buildIndex(a);
    const find = async (q: string) => {
      const found = await searchIndex(async (t) => built.postings.get(t), built.articles, q);
      return Promise.all(found.map(async (i) => (await a.entry(i)).title));
    };
    expect((await find('who patented the telephone'))[0]).toBe('Telephone');
    // Desert matches one word of four: not enough.
    expect(await find('largest hot desert in the world')).toEqual(['Sahara', 'Antarctica']);
    expect((await find('highest mountain on earth'))[0]).toBe('Mount Everest');
    expect(await find('quantum chromodynamics')).toEqual([]);
  });

  it('stops when asked', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(buildIndex(await archive(), { signal: ctrl.signal })).rejects.toThrow();
  });
});

describe('the index on the device', () => {
  it('saves, reads one word at a time, and deletes', async () => {
    const built = await buildIndex(await archive());
    const meta = await saveIndex('w1', built);
    expect(meta.articles).toBe(5);
    expect(await readMeta('w1')).toEqual(meta);
    expect(Array.from((await lookup('w1', 'desert')) ?? [])).toEqual(built.postings.get('desert'));
    expect(await lookup('w2', 'desert')).toBeUndefined();
    await deleteIndex('w1');
    expect(await readMeta('w1')).toBeNull();
    expect(await lookup('w1', 'desert')).toBeUndefined();
  });
});

describe('offline search with an index', () => {
  it('answers from the index when no title matches, after titles', async () => {
    const a = await archive();
    const built = await buildIndex(a);
    const target: SearchTarget = { id: 'w1', title: 'Tiny Wikipedia', archive: a };
    const ranked = (_t: SearchTarget, q: string, limit: number) => searchIndex(async (t) => built.postings.get(t), built.articles, q, limit);
    const found = await searchCollections([target], 'largest hot desert in the world', { ranked, limit: 2 });
    expect(found.passages.map((p) => p.title)).toEqual(['Sahara', 'Antarctica']);
    expect(found.from).toEqual(['Tiny Wikipedia', 'Tiny Wikipedia']);
    // With room, the article found by title follows.
    const more = await searchCollections([target], 'largest hot desert in the world', { ranked, limit: 3 });
    expect(more.passages.map((p) => p.title)).toEqual(['Sahara', 'Antarctica', 'Desert']);
    // A title that matches still comes first, and the index isn't needed.
    const named = await searchCollections([target], 'telephone', { ranked: async () => [999] });
    expect(named.passages.map((p) => p.title)).toEqual(['Telephone']);
  });
});
