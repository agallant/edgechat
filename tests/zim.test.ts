import { describe, expect, it } from 'vitest';
import { memorySource, ZimArchive, ZimError } from '../src/zim/archive';
import { articleText, decodeEntities } from '../src/zim/text';
import { buildZim, enc, html, library } from './zim-fixture';

for (const modern of [true, false]) {
  describe(`reading a ZIM file (${modern ? 'current layout, zstd' : 'pre-2021 layout, uncompressed'})`, () => {
    const open = () => ZimArchive.open(memorySource(buildZim(library(modern), { modern })));

    it('reads the header and metadata', async () => {
      const z = await open();
      expect(z.contentNamespace).toBe(modern ? 'C' : 'A');
      expect(await z.metadata('Title')).toBe('Tiny Wikipedia');
      expect(await z.metadata('Language')).toBe('eng');
      expect(await z.metadata('Nope')).toBeNull();
      expect((await z.mainEntry())?.title).toBe('Main Page');
    });

    it('finds an article by path and by exact title, following redirects', async () => {
      const z = await open();
      const e = await z.findByPath('Telephone');
      expect(e?.title).toBe('Telephone');
      expect((await z.findByPath('Telephony'))?.path).toBe('Telephone');
      expect(await z.findByPath('telephone')).toBeNull();
      expect((await z.findByTitle('Water'))?.path).toBe('Water');
      expect(await z.findByTitle('Fire')).toBeNull();
      const a = await z.read(e!);
      expect(a.mime).toBe('text/html');
      expect(new TextDecoder().decode(a.data)).toContain('Bell patented it in 1876.');
    });

    it('lists titles that start with a prefix, once each', async () => {
      const z = await open();
      expect((await z.titlesStartingWith('Tele', 5)).map((e) => e.title)).toEqual(['Telegraph', 'Telephone']);
      expect(await z.titlesStartingWith('Zebra', 5)).toEqual([]);
      expect((await z.titlesStartingWith('Tele', 1)).length).toBe(1);
    });
  });
}

describe('layouts libzim writes today', () => {
  it('reads a zstd cluster that comes last, with directory entries after it', async () => {
    for (const modern of [true, false]) {
      const bytes = buildZim(library(modern), { modern, contentLast: true, gap: 300 });
      const z = await ZimArchive.open(memorySource(bytes));
      const e = await z.findByPath('Water');
      expect(new TextDecoder().decode((await z.read(e!)).data)).toContain('Water is H');
      expect((await z.findByTitle('Telephone'))?.path).toBe('Telephone');
    }
  });

  it('reads a MIME list longer than 4 KB to its end', async () => {
    const mimesBefore = Array.from({ length: 200 }, (_, i) => `application/x-padding-${i}-${'x'.repeat(30)}`);
    const z = await ZimArchive.open(memorySource(buildZim(library(true), { mimesBefore })));
    expect((await z.read((await z.findByPath('Telephone'))!)).mime).toBe('text/html');
  });

  it('rejects a MIME list with no end', async () => {
    const bytes = buildZim(library(true));
    const pathPtrPos = Number(new DataView(bytes.buffer).getBigUint64(32, true));
    bytes[pathPtrPos - 1] = 0x78;
    await expect(ZimArchive.open(memorySource(bytes))).rejects.toThrow(/damaged/);
  });

  it('takes a MIME type of 4096 bytes and rejects one of 4097, wherever the chunks fall', async () => {
    // The list starts at byte 80 and is read in 4 KB chunks; a short type first moves the
    // long one's end across a chunk boundary.
    for (const lead of [[], ['a/b'], ['a/'.padEnd(4093, 'x')]]) {
      const ok = buildZim(library(true), { mimesBefore: [...lead, 'y'.repeat(4096)] });
      expect((await (await ZimArchive.open(memorySource(ok))).findByPath('Water'))?.mime).toBe('text/html');
      const bad = buildZim(library(true), { mimesBefore: [...lead, 'y'.repeat(4097)] });
      await expect(ZimArchive.open(memorySource(bad))).rejects.toThrow(/damaged/);
    }
  });

  it('rejects a MIME type too long to be real, without reading on', async () => {
    const bytes = buildZim(library(true), { mimesBefore: ['x'.repeat(200_000)] });
    let reads = 0;
    const source = memorySource(bytes);
    const counted = { size: source.size, read: (at: number, n: number) => (reads++, source.read(at, n)) };
    await expect(ZimArchive.open(counted)).rejects.toThrow(/damaged/);
    expect(reads).toBeLessThan(5);
  });

  it('steps over deleted entries, which have no cluster fields', async () => {
    const items = [...library(true), { ns: 'C', path: 'Middle_marker', deleted: true }, { ns: 'C', path: 'Mz', deleted: true }];
    const z = await ZimArchive.open(memorySource(buildZim(items)));
    for (const path of ['Main_Page', 'Telegraph', 'Telephone', 'Water']) expect((await z.findByPath(path))?.path).toBe(path);
    expect(await z.findByPath('Middle_marker')).toBeNull();
  });
});

describe('files EdgeChat cannot read', () => {
  it('says so for something that is not a ZIM file', async () => {
    await expect(ZimArchive.open(memorySource(enc.encode('<html>not a zim</html>'.repeat(10))))).rejects.toThrow(ZimError);
  });

  it('explains that xz-compressed files are not supported yet', async () => {
    const bytes = buildZim(library(true), { modern: true, compression: 4 });
    const z = await ZimArchive.open(memorySource(bytes));
    const e = await z.findByPath('Water');
    await expect(z.read(e!)).rejects.toThrow(/xz/);
  });

  it('rejects a header that points outside the file', async () => {
    const bytes = buildZim(library(true));
    new DataView(bytes.buffer).setBigUint64(32, BigInt(bytes.length + 10), true);
    await expect(ZimArchive.open(memorySource(bytes))).rejects.toThrow(/damaged/);
  });
});

describe('article text', () => {
  it('keeps the paragraphs and drops markup, styles and reference marks', () => {
    const t = articleText(html('T', '<p>A <b>telephone</b> is a device.<sup class="reference">[1]</sup></p><table><tr><td><p>Infobox</p></td></tr></table><p>Bell patented it in 1876.[2]</p>'));
    expect(t).toBe('A telephone is a device.\n\nBell patented it in 1876.');
  });

  it('stops near the limit, at a sentence end', () => {
    const p = Array.from({ length: 50 }, (_, i) => `Sentence ${i} is here.`).join(' ');
    const t = articleText(`<p>${p}</p>`, 200);
    expect(t.length).toBeLessThanOrEqual(200);
    expect(t.endsWith('here.')).toBe(true);
  });

  it('uses all the text of a page without paragraphs', () => {
    expect(articleText('<html><head><title>x</title></head><body><div>Just <i>text</i></div></body></html>')).toBe('Just text');
  });

  it('leaves no tag behind, even from nested or cut-off ones', () => {
    for (const bad of ['<p>a <scr<script>ipt>alert(1)</script> b <img src=x</p>', '<p>x <<b>script>y</p>', '<div>z <scr<b>ipt</div>']) {
      expect(articleText(bad)).not.toContain('<');
    }
    expect(articleText('<p>1 &lt; 2 and 3 &gt; 2</p>')).toBe('1 < 2 and 3 > 2');
  });

  it('drops a whole table, nested ones and all, and keeps an unclosed one', () => {
    const nested = '<table><tr><td><table><tr><td>x</td></tr></table><p>Infobox note</p></td></tr></table><p>Article prose.</p>';
    expect(articleText(nested)).toBe('Article prose.');
    expect(articleText('<p>Before.</p><table><tr><td><p>Cell.</p>')).toBe('Before.\n\nCell.');
  });

  it('keeps the ellipsis within the limit', () => {
    expect(articleText('<p>abcdefghijk</p>', 10)).toBe('abcdefghi…');
    expect(articleText('<p>abcdefghijk</p>', 0)).toBe('');
  });

  it('keeps the rest of the page after an element left open', () => {
    expect(articleText('<p>One.</p><sup>[1]<p>Two.</p>')).toBe('One.\n\nTwo.');
    expect(articleText('<p>One.</p><script>x()<p>Two.</p>')).toBe('One.\n\nTwo.');
    expect(articleText('<script>a("</style>")</script><style>p{}</style><p>Body.</p>')).toBe('Body.');
    expect(articleText('<style>p::after{content:"<script>"}</style><p>Article prose.</p><script>x()</script>')).toBe('Article prose.');
    // A tag inside a comment starts nothing, and one never closed doesn't stop the rest.
    expect(articleText('<!-- <template> --><p>Article <script>code()</script> prose.</p>')).toBe('Article prose.');
    expect(articleText('<template><p>Article <script>code()</script> prose.</p>')).toBe('Article prose.');
    expect(articleText('<!-- <p>Hidden.</p> --><p>Shown.</p>')).toBe('Shown.');
    expect(articleText('<p>Visible <!-- <script>hidden()</script> --> prose.</p>')).toBe('Visible prose.');
    expect(articleText('<p>Visible <!-- never ended <b>x</b></p>')).toBe('Visible');
    expect(articleText('<P CLASS="x">Upper.</P ><pre>not a paragraph</pre>')).toBe('Upper.');
  });

  it('stays linear on markup that never closes', () => {
    for (const open of ['<p>', '<sup>', '<script>', '<style ', '<p ', '<head>', '<table ', '<table>', '<!-- --> <script>', '<template> <p>']) {
      const bad = `${open}x `.repeat(100_000);
      const t0 = performance.now();
      articleText(bad);
      // Quadratic scanning takes many seconds on this; a linear scan, milliseconds.
      expect(performance.now() - t0).toBeLessThan(1000);
    }
  });

  it('decodes entities', () => {
    expect(decodeEntities('&constructor; &toString; &AMP;')).toBe('&constructor; &toString; &');
    expect(decodeEntities('H&#8322;O &amp; &lt;b&gt; &#x2014; &nbsp;&bogus;')).toBe('H₂O & <b> —  &bogus;');
  });
});
