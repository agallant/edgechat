import { describe, expect, it } from 'vitest';
import { memorySource, ZimArchive } from '../src/zim/archive';
import { articleUrl, capitalisations, isDisambiguation, parseArticleHash, searchCollections, singulars, titleCandidates } from '../src/zim/search';
import { buildZim, html, type Item } from './zim-fixture';

const items: Item[] = [
  { ns: 'C', path: 'Telephone', title: 'Telephone', mime: 'text/html', content: html('Telephone', '<p>A telephone carries speech. Bell patented it in 1876.</p>') },
  { ns: 'C', path: 'Alexander_Graham_Bell', title: 'Alexander Graham Bell', mime: 'text/html', content: html('Bell', '<p>Alexander Graham Bell was an inventor. See also <a class="mw-disambig" href="Bell_(disambiguation)">Bell</a>.</p>') },
  { ns: 'C', path: 'Bell', title: 'Bell', mime: 'text/html', content: html('Bell', '<p>A bell is a percussion instrument.</p>') },
  { ns: 'C', path: 'Photosynthesis', title: 'Photosynthesis', mime: 'text/html', content: html('Photosynthesis', '<p>Plants make sugar from light.</p>') },
  { ns: 'C', path: 'Ada_Lovelace', title: 'Ada Lovelace', mime: 'text/html', content: html('Ada Lovelace', '<p>Ada Lovelace wrote the first program.</p>') },
  { ns: 'C', path: 'Lovelace', to: 'Ada_Lovelace' },
  { ns: 'C', path: 'Volcano', title: 'Volcano', mime: 'text/html', content: html('Volcano', '<p>A volcano is a rupture in a crust.</p>') },
  { ns: 'C', path: 'Galaxy', title: 'Galaxy', mime: 'text/html', content: html('Galaxy', '<p>A galaxy is a system of stars.</p>') },
  { ns: 'C', path: 'DNA', title: 'DNA', mime: 'text/html', content: html('DNA', '<p>DNA carries genetic instructions.</p>') },
  { ns: 'C', path: 'Mercury', title: 'Mercury', mime: 'text/html', content: html('Mercury', '<p><b>Mercury</b> may refer to:</p><ul><li>Mercury (planet)</li></ul>') },
  { ns: 'C', path: 'Thermometer', title: 'Thermometer', mime: 'text/html', content: html('Thermometer', '<p>A thermometer measures temperature.</p>') },
  { ns: 'C', path: 'logo.png', title: 'logo.png', mime: 'image/png', content: 'PNG' },
  { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny Wikipedia' },
];

async function target(id = 'w1', title = 'Tiny Wikipedia') {
  return { id, title, archive: await ZimArchive.open(memorySource(buildZim(items))) };
}

describe('turning a question into titles', () => {
  it('tries runs of words, longest first, without filler at the ends', () => {
    expect(titleCandidates('invented the telephone')).toEqual(['telephone']);
    expect(titleCandidates('alexander graham bell')).toEqual([
      'alexander graham bell',
      'alexander graham',
      'graham bell',
      'alexander',
      'graham',
      'bell',
    ]);
    expect(titleCandidates('the history of rome?')).toEqual(['history of rome', 'history', 'rome']);
  });

  it('writes a phrase the ways titles are capitalised', () => {
    expect(capitalisations('ada lovelace')).toEqual(['Ada lovelace', 'Ada Lovelace', 'ada lovelace']);
    expect(capitalisations('Photosynthesis')).toEqual(['Photosynthesis']);
    expect(capitalisations('dna')).toEqual(['Dna', 'dna', 'DNA']);
  });

  it('guesses the singular of the last word', () => {
    expect(singulars('volcanoes')).toEqual(['volcano', 'volcanoe']);
    expect(singulars('black holes')).toEqual(['black hole']);
    expect(singulars('galaxies')).toEqual(['galaxy', 'galaxie']);
    expect(singulars('churches')).toEqual(['church', 'churche']);
    for (const w of ['glass', 'virus', 'analysis', 'gas', 'water']) expect(singulars(w), w).toEqual([]);
  });

  it('spots disambiguation pages', () => {
    expect(isDisambiguation(html('Mercury', '<p>Mercury may refer to:</p>'))).toBe(true);
    expect(isDisambiguation('<div id="disambigbox"></div><p>Bell</p>')).toBe(true);
    expect(isDisambiguation(html('Bell', '<p>A bell is a percussion instrument.</p>'))).toBe(false);
    expect(isDisambiguation('<table id="x" class="metadata dmbox dmbox-disambig"></table><p>Bell</p>')).toBe(true);
    // A link to a disambiguation page, or "may mean" in prose, doesn't make an article one.
    expect(isDisambiguation(html('Alexander Graham Bell', '<p>Inventor; see <a class="mw-disambig" href="Bell">Bell</a>.</p>'))).toBe(false);
    expect(isDisambiguation(html('Sign language', '<p>A sign language uses gestures. A gesture may mean a word or a whole sentence.</p>'))).toBe(false);
    expect(isDisambiguation(html('Mercury', '<p>Mercury may also refer to:</p>'))).toBe(true);
  });
});

describe('searching offline collections', () => {
  it('finds the article a question names, with a link that opens it in EdgeChat', async () => {
    const ctx = await searchCollections([await target()], 'invented the telephone');
    expect(ctx.passages.map((p) => p.title)).toEqual(['Telephone']);
    expect(ctx.passages[0]!.text).toBe('A telephone carries speech. Bell patented it in 1876.');
    expect(ctx.passages[0]!.url).toBe(articleUrl('w1', 'Telephone'));
    expect(ctx.from).toEqual(['Tiny Wikipedia']);
  });

  it('prefers the longest title, not the words inside it', async () => {
    const ctx = await searchCollections([await target()], 'alexander graham bell');
    expect(ctx.passages.map((p) => p.title)).toEqual(['Alexander Graham Bell']);
  });

  it('follows redirects, and falls back to titles that start with the phrase', async () => {
    expect((await searchCollections([await target()], 'lovelace')).passages.map((p) => p.title)).toEqual(['Ada Lovelace']);
    expect((await searchCollections([await target()], 'photosynth')).passages.map((p) => p.title)).toEqual(['Photosynthesis']);
  });

  it('skips files that are not articles, and finds nothing for an unknown subject', async () => {
    expect((await searchCollections([await target()], 'logo.png')).passages).toEqual([]);
    expect((await searchCollections([await target()], 'quantum chromodynamics')).passages).toEqual([]);
  });

  it('finds plurals and abbreviations by their article titles', async () => {
    const t = await target();
    expect((await searchCollections([t], 'volcanoes')).passages.map((p) => p.title)).toEqual(['Volcano']);
    expect((await searchCollections([t], 'galaxies')).passages.map((p) => p.title)).toEqual(['Galaxy']);
    expect((await searchCollections([t], 'dna')).passages.map((p) => p.title)).toEqual(['DNA']);
  });

  it('passes over a disambiguation page for a real article, and uses it only when there is nothing else', async () => {
    const t = await target();
    expect((await searchCollections([t], 'mercury thermometer')).passages.map((p) => p.title)).toEqual(['Thermometer']);
    expect((await searchCollections([t], 'mercury')).passages.map((p) => p.title)).toEqual(['Mercury']);
  });

  it('keeps an article that links to a disambiguation page', async () => {
    const t = await target();
    expect((await searchCollections([t], 'alexander graham bell')).passages.map((p) => p.title)).toEqual(['Alexander Graham Bell']);
  });

  it('searches every collection and says which one each passage came from', async () => {
    const ctx = await searchCollections([await target('a', 'First'), await target('b', 'Second')], 'telephone', { limit: 3 });
    expect(ctx.from).toEqual(['First', 'Second']);
    expect(ctx.passages.map((p) => p.url)).toEqual([articleUrl('a', 'Telephone'), articleUrl('b', 'Telephone')]);
  });

  it('keeps what healthy collections found when another can’t be read', async () => {
    const good = await target('a', 'Good');
    // Damaged at each step a search takes: finding a title, a prefix, or reading the article.
    const steps = [
      ['findByPath', 'telephone'],
      ['findByPath', 'photosynth'],
      ['titlesStartingWith', 'photosynth'],
      ['read', 'telephone'],
    ] as const;
    for (const [fail, query] of steps) {
      const bad = await target('b', 'Bad');
      Object.assign(bad.archive, { [fail]: () => Promise.reject(new Error('This ZIM file is damaged.')) });
      const ctx = await searchCollections([bad, good], query);
      expect(ctx.from, `${fail} / ${query}`).toEqual(['Good']);
    }
  });

  it('lets a healthy collection answer when the best match elsewhere can’t be read', async () => {
    // "Bell Telephone" is the longer title, but its article won't read: the shorter titles in
    // the healthy collection answer instead of nothing.
    const extra: Item = { ns: 'C', path: 'Bell_Telephone', title: 'Bell Telephone', mime: 'text/html', content: html('BT', '<p>A company.</p>') };
    const bad = { id: 'b', title: 'Bad', archive: await ZimArchive.open(memorySource(buildZim([...items, extra]))) };
    bad.archive.read = () => Promise.reject(new Error('This ZIM file is damaged.'));
    const ctx = await searchCollections([bad, await target('a', 'Good')], 'bell telephone');
    expect(ctx.passages.map((p) => p.title)).toEqual(['Bell', 'Telephone']);
    expect(ctx.skipped).toEqual(['Bad']);
    // Unreadable matches don't use up the limit either.
    const bads = await Promise.all(['x', 'y', 'z'].map((id) => target(id, id)));
    for (const b2 of bads) b2.archive.read = () => Promise.reject(new Error('damaged'));
    const four = await searchCollections([...bads, await target('a', 'Good')], 'telephone');
    expect(four.from).toEqual(['Good']);
    expect(four.skipped).toEqual(['x', 'y', 'z']);
  });

  it('fails only when every collection does', async () => {
    const bad = await target('b', 'Bad');
    bad.archive.findByPath = () => Promise.reject(new Error('This ZIM file is damaged.'));
    await expect(searchCollections([bad], 'telephone')).rejects.toThrow('damaged');
    // Nothing found in a healthy one is an answer, not an error.
    expect((await searchCollections([bad, await target()], 'quantum chromodynamics')).passages).toEqual([]);
  });
});

describe('links to offline articles', () => {
  it('round-trips any path, slashes and all', () => {
    const url = articleUrl('w1', 'AC/DC (band)?');
    expect(url).toBe('#knowledge/w1/AC%2FDC%20(band)%3F');
    expect(parseArticleHash(url)).toEqual({ collection: 'w1', path: 'AC/DC (band)?' });
    expect(parseArticleHash('#knowledge')).toBeNull();
    expect(parseArticleHash('#knowledge/w1/%E0%A4%A')).toBeNull();
  });
});
