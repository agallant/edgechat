import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { memorySource, ZimArchive } from '../src/zim/archive';
import { buildIndex, htmlCount, searchIndex, stem, tokenize, type BuiltIndex } from '../src/zim/fulltext';
import { deleteIndex, indexEpoch, lookup, pruneIndexes, readMeta, saveIndex, UPGRADE_BLOCKED } from '../src/zim/fulltext-store';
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

  it('splits scripts written without spaces into words, in articles and questions alike', () => {
    const words = tokenize('长城是中国古代的军事防御工程');
    expect(words).toContain('长城');
    expect(words).toContain('军事');
    expect(tokenize('长城在哪里')).toContain('长城');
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

  it('judges size by the article count a file gives, not its entries', async () => {
    expect(htmlCount('text/html=250000;image/webp=1100000')).toBe(250000);
    expect(htmlCount('image/png=3')).toBeNull();
    expect(htmlCount(null)).toBeNull();
    const counted = (n: number) => ZimArchive.open(memorySource(buildZim([...items, { ns: 'M', path: 'Counter', mime: 'text/plain', content: `text/html=${n};image/png=1` }])));
    await expect(buildIndex(await counted(400_000))).rejects.toThrow(/too large/);
    expect((await buildIndex(await counted(5))).articles).toBe(5);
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

describe('saving alongside other tabs', () => {
  /** A stand-in for Web Locks: one holder per name at a time, in request order; a waiting request rejects as soon as its signal aborts. */
  function fakeLocks() {
    const tails = new Map<string, Promise<unknown>>();
    return {
      request: (name: string, opts: { signal?: AbortSignal }, fn: () => Promise<unknown>) => {
        const before = tails.get(name) ?? Promise.resolve();
        const run = new Promise((resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (opts.signal?.aborted) return abort();
          opts.signal?.addEventListener('abort', abort, { once: true });
          void before.then(() => {
            opts.signal?.removeEventListener('abort', abort);
            if (opts.signal?.aborted) return;
            fn().then(resolve, reject);
          });
        });
        tails.set(name, before.then(() => run).catch(() => undefined));
        return run;
      },
    };
  }
  const big = (): BuiltIndex => ({ postings: new Map(Array.from({ length: 5000 }, (_, i) => [`w${i}`, [i * 2]])), articles: 5000 });

  it('deletes an index only after a save of it has finished, so the save leaves nothing behind', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() });
    try {
      const saving = saveIndex('w3', big());
      // Removed while the save is still writing its batches.
      await deleteIndex('w3');
      await saving;
      expect(await readMeta('w3')).toBeNull();
      expect(await lookup('w3', 'w4999')).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a save that finishes after its collection was removed in another tab', async () => {
    await deleteIndex('w5', { forGood: true });
    await expect(saveIndex('w5', big())).rejects.toThrow(/removed/);
    expect(await readMeta('w5')).toBeNull();
    expect(await lookup('w5', 'w0')).toBeUndefined();
    // Removing only the index leaves the collection free to build one again.
    await deleteIndex('w6');
    expect((await saveIndex('w6', big())).terms).toBe(5000);
  });

  it('refuses a build that began before its index was removed in another tab', async () => {
    const epoch = await indexEpoch('w8');
    // The build is still reading when another tab removes the index.
    await deleteIndex('w8');
    await expect(saveIndex('w8', big(), { epoch })).rejects.toThrow(/removed/);
    expect(await readMeta('w8')).toBeNull();
    // A build that begins after the removal saves.
    expect((await saveIndex('w8', big(), { epoch: await indexEpoch('w8') })).terms).toBe(5000);
  });

  it('gives up waiting for another save when stopped, without waiting for that save to finish', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    try {
      // Another tab holds the lock until it's told to let go.
      let release!: () => void;
      const holder = locks.request('edgechat-index:w7', {}, () => new Promise<void>((r) => (release = r)));
      const ctrl = new AbortController();
      const waiting = saveIndex('w7', big(), { signal: ctrl.signal });
      ctrl.abort();
      // Rejects while the holder still has the lock: without the signal on the lock request it would wait for ever.
      await expect(waiting).rejects.toThrow();
      release();
      await holder;
      expect(await readMeta('w7')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('removes, at startup, the indexes of collections no longer listed', async () => {
    const one = (): BuiltIndex => ({ postings: new Map([['desert', [2]]]), articles: 1 });
    await saveIndex('p1', one());
    await saveIndex('p2', one());
    // p2's removal failed part way: its collection is gone from the list, its index isn't.
    await pruneIndexes(new Set(['p1']));
    expect(await readMeta('p1')).not.toBeNull();
    expect(await readMeta('p2')).toBeNull();
    expect(await lookup('p2', 'desert')).toBeUndefined();
    // And no build still running elsewhere can bring it back.
    await expect(saveIndex('p2', one())).rejects.toThrow(/removed/);
  });

  it('marks a collection removed at startup even when its index is already empty', async () => {
    // An earlier index-only removal left just an epoch; a build in another tab began after it.
    await deleteIndex('p5');
    const epoch = await indexEpoch('p5');
    // The collection was then removed, but the tab closed before its index cleanup ran.
    await pruneIndexes(new Set());
    await expect(saveIndex('p5', { postings: new Map([['desert', [2]]]), articles: 1 }, { epoch })).rejects.toThrow(/removed/);
    expect(await readMeta('p5')).toBeNull();
  });

  it('also finds, at startup, postings a closed tab left without any record of them', async () => {
    // A save cut off after a batch, before its meta, epoch or any marker was written.
    await indexEpoch('p3'); // Opens (and creates) the database without writing anything for p3.
    const raw = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('edgechat-fulltext', 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = raw.transaction('postings', 'readwrite');
      tx.objectStore('postings').put(Uint32Array.from([2]), 'p3\u0000desert');
      tx.objectStore('postings').put(Uint32Array.from([4]), 'p3\u0000sahara');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    raw.close();
    await saveIndex('p4', { postings: new Map([['desert', [2]]]), articles: 1 });
    await pruneIndexes(new Set(['p4']));
    expect(await lookup('p3', 'desert')).toBeUndefined();
    expect(await lookup('p3', 'sahara')).toBeUndefined();
    expect(await lookup('p4', 'desert')).toBeDefined();
  });

  it('stops part way when asked, and takes back what it wrote', async () => {
    const ctrl = new AbortController();
    const saving = saveIndex('w4', big(), { signal: ctrl.signal, onProgress: () => ctrl.abort() });
    await expect(saving).rejects.toThrow();
    expect(await readMeta('w4')).toBeNull();
    expect(await lookup('w4', 'w0')).toBeUndefined();
  });
});

describe('offline search with an index', () => {
  it('stops ranking when the search is stopped', async () => {
    const many = Array.from({ length: 120_000 }, (_, i) => i * 2);
    const ctrl = new AbortController();
    const ranking = searchIndex(async () => many, 200_000, 'desert', 3, ctrl.signal);
    ctrl.abort();
    await expect(ranking).rejects.toThrow(/Stopped/);
    const stopped = new AbortController();
    stopped.abort();
    // An already-stopped search doesn't even read the index.
    const read = vi.fn(async () => [2]);
    await expect(searchIndex(read, 10, 'desert', 3, stopped.signal)).rejects.toThrow(/Stopped/);
    expect(read).not.toHaveBeenCalled();
  });

  it('finds an article by a word inside an unspaced opening', async () => {
    const a = await ZimArchive.open(
      memorySource(
        buildZim([
          { ns: 'C', path: '防御工程', title: '防御工程', mime: 'text/html', content: html('防御工程', '<p>长城是中国古代的军事防御工程。</p>') },
          { ns: 'C', path: '北京', title: '北京', mime: 'text/html', content: html('北京', '<p>北京是首都。</p>') },
          { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny' },
        ]),
      ),
    );
    const built = await buildIndex(a);
    const found = await searchIndex(async (t) => built.postings.get(t), built.articles, '长城在哪里');
    expect(found).toHaveLength(1);
    expect((await a.entry(found[0]!)).title).toBe('防御工程');
  });

  it('keeps a title that covers the whole question first, counting words as the index does', async () => {
    const zh = ZimArchive.open(
      memorySource(
        buildZim([
          { ns: 'C', path: '中华人民共和国', title: '中华人民共和国', mime: 'text/html', content: html('中华人民共和国', '<p>中华人民共和国位于东亚。</p>') },
          { ns: 'C', path: '北京', title: '北京', mime: 'text/html', content: html('北京', '<p>北京是中华人民共和国的首都。</p>') },
          { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny' },
        ]),
      ),
    );
    const a = await zh;
    const built = await buildIndex(a);
    const target: SearchTarget = { id: 'zh', title: 'Tiny', archive: a };
    const ranked = (_t: SearchTarget, q: string, limit: number) => searchIndex(async (t) => built.postings.get(t), built.articles, q, limit);
    const found = await searchCollections([target], '中华人民共和国', { ranked, limit: 2 });
    expect(found.passages[0]?.title).toBe('中华人民共和国');
  });

  it('lets any title that covers the question keep its place, not only the first found', async () => {
    const a = await ZimArchive.open(
      memorySource(
        buildZim([
          { ns: 'C', path: '北京', title: '北京', mime: 'text/html', content: html('北京', '<p>北京是首都。</p>') },
          { ns: 'C', path: '中华人民共和国', title: '中华人民共和国', mime: 'text/html', content: html('中华人民共和国', '<p>中华人民共和国位于东亚。</p>') },
          { ns: 'C', path: '东京', title: '东京', mime: 'text/html', content: html('东京', '<p>东京是首都，位于东亚。</p>') },
          { ns: 'C', path: '首尔', title: '首尔', mime: 'text/html', content: html('首尔', '<p>首尔是首都，位于东亚。</p>') },
          { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny' },
        ]),
      ),
    );
    const target: SearchTarget = { id: 'zh2', title: 'Tiny', archive: a };
    // An index that would answer with the other capitals.
    const others = [(await a.findByPath('东京'))!.index, (await a.findByPath('首尔'))!.index];
    const ranked = async () => others;
    // 北京 covers one of the question's words; 中华人民共和国, found after it, covers three of six.
    const found = await searchCollections([target], '北京 中华人民共和国 首都 东亚', { ranked, limit: 2 });
    expect(found.passages.map((p) => p.title).sort()).toEqual(['中华人民共和国', '北京'].sort());
  });

  it('keeps an exact title first when the question repeats its word', async () => {
    const a = await archive();
    const built = await buildIndex(a);
    const target: SearchTarget = { id: 'w1', title: 'Tiny Wikipedia', archive: a };
    const ranked = (_t: SearchTarget, q: string, limit: number) => searchIndex(async (t) => built.postings.get(t), built.articles, q, limit);
    const found = await searchCollections([target], 'Desert Desert Desert Desert', { ranked, limit: 2 });
    expect(found.passages[0]?.title).toBe('Desert');
  });

  it("still searches by title when the index can't be read", async () => {
    const a = await archive();
    const target: SearchTarget = { id: 'w1', title: 'Tiny Wikipedia', archive: a };
    const ranked = () => Promise.reject(new Error('IndexedDB is unavailable'));
    const found = await searchCollections([target], 'Antarc', { ranked });
    expect(found.passages.map((p) => p.title)).toEqual(['Antarctica']);
    expect(found.skipped).toEqual([]);
  });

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

describe('updating the index database alongside other tabs', () => {
  const open = (version: number, upgrade?: (d: IDBDatabase) => void) =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('edgechat-fulltext', version);
      req.onupgradeneeded = () => upgrade?.(req.result);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const drop = () =>
    new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase('edgechat-fulltext');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });

  it('lets a newer version upgrade, and gives up on an older tab that holds the database', async () => {
    await readMeta('w1'); // This tab has the database open.
    // A newer version in another tab upgrades: this tab lets go instead of blocking it.
    const newer = await open(3);
    newer.close();
    await drop();
    // An older tab holds version 1 and ignores requests to let go.
    const older = await open(1, (d) => {
      d.createObjectStore('postings');
      d.createObjectStore('meta');
    });
    older.onversionchange = null;
    await expect(saveIndex('w1', { postings: new Map([['desert', [2]]]), articles: 1 })).rejects.toThrow(UPGRADE_BLOCKED);
    older.close();
    // Once it's gone, the next use opens and upgrades.
    expect((await saveIndex('w1', { postings: new Map([['desert', [2]]]), articles: 1 })).terms).toBe(1);
  });
});
