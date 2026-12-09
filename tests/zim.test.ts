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

  it('decodes entities', () => {
    expect(decodeEntities('H&#8322;O &amp; &lt;b&gt; &#x2014; &nbsp;&bogus;')).toBe('H₂O & <b> —  &bogus;');
  });
});
