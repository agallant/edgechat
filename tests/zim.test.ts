import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { memorySource, ZimArchive, ZimError } from '../src/zim/archive';
import { articleText, decodeEntities } from '../src/zim/text';

interface Item {
  ns: string;
  path: string;
  title?: string;
  mime?: string;
  content?: string;
  /** Path of the entry this one redirects to. */
  to?: string;
  /** A deleted entry: in the index, with no content and no cluster fields. */
  deleted?: boolean;
}

const enc = new TextEncoder();

/**
 * A small ZIM file. `modern` writes the current layout: articles in `C`, no title list in the
 * header, the title order in `X/listing/titleOrdered/v1` (articles only) in an uncompressed
 * cluster, and content compressed with zstd. Otherwise the pre-2021 layout: articles in `A`, the
 * title list from the header, uncompressed content with 64-bit blob offsets.
 */
function buildZim(
  items: Item[],
  { modern = true, compression = 5, mimesBefore = [] as string[], contentLast = false, gap = 0 } = {},
): Uint8Array {
  // `mimesBefore` pads the MIME list; `contentLast` puts the content cluster after the listing;
  // `gap` leaves bytes between the last cluster and the pointer list, as directory entries are in
  // files libzim writes today.
  const mimes = [...mimesBefore, ...new Set(items.filter((i) => i.mime).map((i) => i.mime!))];
  const all = [...items];
  const key = (i: Item) => i.ns + i.path;
  all.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const contentNs = modern ? 'C' : 'A';
  const titleOrder = (list: Item[]) =>
    list
      .map((it) => all.indexOf(it))
      .sort((a, b) => {
        const ka = all[a]!.ns + (all[a]!.title ?? all[a]!.path);
        const kb = all[b]!.ns + (all[b]!.title ?? all[b]!.path);
        return Buffer.compare(Buffer.from(ka), Buffer.from(kb));
      });
  if (modern) {
    const x: Item = { ns: 'X', path: 'listing/titleOrdered/v1', mime: 'application/octet-stream+zimlisting' };
    all.push(x);
    all.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    if (!mimes.includes(x.mime!)) mimes.push(x.mime!);
    // After X is added, so the entry numbers are final.
    const listing = titleOrder(all.filter((i) => i.ns === contentNs && !i.to && !i.deleted));
    (x as Item & { bytes?: Buffer }).bytes = Buffer.alloc(listing.length * 4);
    listing.forEach((n, i) => (x as Item & { bytes: Buffer }).bytes.writeUInt32LE(n, i * 4));
  }

  // Blobs: content in cluster 0, the listing in cluster 1.
  const content = all.filter((i) => i.content !== undefined);
  const place = new Map<Item, { cluster: number; blob: number }>();
  const listingItem = all.find((i) => i.ns === 'X');
  const contentCluster = listingItem && contentLast ? 1 : 0;
  content.forEach((it, i) => place.set(it, { cluster: contentCluster, blob: i }));
  if (listingItem) place.set(listingItem, { cluster: 1 - contentCluster, blob: 0 });

  const cluster = (blobs: Uint8Array[], wide: boolean, comp: number) => {
    const size = wide ? 8 : 4;
    const offsets = Buffer.alloc((blobs.length + 1) * size);
    let at = offsets.length;
    blobs.forEach((b, i) => {
      if (wide) offsets.writeBigUInt64LE(BigInt(at), i * size);
      else offsets.writeUInt32LE(at, i * size);
      at += b.length;
    });
    if (wide) offsets.writeBigUInt64LE(BigInt(at), blobs.length * size);
    else offsets.writeUInt32LE(at, blobs.length * size);
    const raw = Buffer.concat([offsets, ...blobs]);
    const body = comp === 5 ? zstdCompressSync(raw) : raw;
    return Buffer.concat([Buffer.from([comp | (wide ? 0x10 : 0)]), body]);
  };
  const clusters = [cluster(content.map((c) => enc.encode(c.content)), !modern, modern ? compression : 1)];
  if (listingItem) clusters.push(cluster([(listingItem as Item & { bytes: Buffer }).bytes], false, 1));
  if (contentCluster === 1) clusters.reverse();

  const mimeList = Buffer.concat([...mimes.map((m) => Buffer.from(`${m}\0`)), Buffer.from([0])]);
  const dirents = all.map((it) => {
    const head = Buffer.alloc(it.deleted ? 8 : it.to ? 12 : 16);
    head.writeUInt16LE(it.deleted ? 0xfffd : it.to ? 0xffff : mimes.indexOf(it.mime!), 0);
    head[2] = 0;
    head[3] = it.ns.charCodeAt(0);
    head.writeUInt32LE(0, 4);
    if (it.deleted) {
      // No cluster fields.
    } else if (it.to) head.writeUInt32LE(all.findIndex((t) => t.ns === it.ns && t.path === it.to), 8);
    else {
      const p = place.get(it)!;
      head.writeUInt32LE(p.cluster, 8);
      head.writeUInt32LE(p.blob, 12);
    }
    return Buffer.concat([head, Buffer.from(`${it.path}\0${it.title ?? ''}\0`)]);
  });

  const mimePos = 80;
  const pathPtrPos = mimePos + mimeList.length;
  const titlePtrPos = pathPtrPos + all.length * 8;
  const titleList = modern ? Buffer.alloc(0) : Buffer.alloc(all.length * 4);
  if (!modern) titleOrder(all).forEach((n, i) => titleList.writeUInt32LE(n, i * 4));
  let at = titlePtrPos + titleList.length;
  const direntPos = dirents.map((d) => ((at += d.length), at - d.length));
  const clusterPos = clusters.map((c) => ((at += c.length), at - c.length));
  const filler = Buffer.alloc(gap, 0xab);
  const clusterPtrPos = at + gap;
  const checksumPos = clusterPtrPos + clusters.length * 8;

  const header = Buffer.alloc(80);
  header.writeUInt32LE(72173914, 0);
  header.writeUInt16LE(modern ? 6 : 5, 4);
  header.writeUInt16LE(modern ? 3 : 0, 6);
  header.writeUInt32LE(all.length, 24);
  header.writeUInt32LE(clusters.length, 28);
  header.writeBigUInt64LE(BigInt(pathPtrPos), 32);
  header.writeBigUInt64LE(modern ? 0xffffffffffffffffn : BigInt(titlePtrPos), 40);
  header.writeBigUInt64LE(BigInt(clusterPtrPos), 48);
  header.writeBigUInt64LE(BigInt(mimePos), 56);
  const main = all.findIndex((i) => i.ns === contentNs && i.path === 'Main_Page');
  header.writeUInt32LE(main < 0 ? 0xffffffff : main, 64);
  header.writeUInt32LE(0xffffffff, 68);
  header.writeBigUInt64LE(BigInt(checksumPos), 72);

  const ptrs = Buffer.alloc(all.length * 8);
  direntPos.forEach((p, i) => ptrs.writeBigUInt64LE(BigInt(p), i * 8));
  const cptrs = Buffer.alloc(clusters.length * 8);
  clusterPos.forEach((p, i) => cptrs.writeBigUInt64LE(BigInt(p), i * 8));
  return new Uint8Array(Buffer.concat([header, mimeList, ptrs, titleList, ...dirents, ...clusters, filler, cptrs, Buffer.alloc(16)]));
}

const html = (title: string, body: string) =>
  `<!DOCTYPE html><html><head><title>${title}</title><style>p{color:red}</style></head><body><h1>${title}</h1>${body}</body></html>`;

function library(modern: boolean): Item[] {
  const ns = modern ? 'C' : 'A';
  return [
    { ns, path: 'Telephone', title: 'Telephone', mime: 'text/html', content: html('Telephone', '<p>A <b>telephone</b> is a device.<sup>[1]</sup></p><p>Bell patented it in 1876.</p>') },
    { ns, path: 'Telegraph', title: 'Telegraph', mime: 'text/html', content: html('Telegraph', '<p>A telegraph sends messages.</p>') },
    { ns, path: 'Telephony', to: 'Telephone' },
    { ns, path: 'Water', title: 'Water', mime: 'text/html', content: html('Water', '<p>Water is H<sub>2</sub>O &amp; more.</p>') },
    { ns, path: 'Main_Page', title: 'Main Page', mime: 'text/html', content: html('Main Page', '<p>Welcome.</p>') },
    { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny Wikipedia' },
    { ns: 'M', path: 'Language', mime: 'text/plain', content: 'eng' },
  ];
}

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

  it('decodes entities', () => {
    expect(decodeEntities('&constructor; &toString; &AMP;')).toBe('&constructor; &toString; &');
    expect(decodeEntities('H&#8322;O &amp; &lt;b&gt; &#x2014; &nbsp;&bogus;')).toBe('H₂O & <b> —  &bogus;');
  });
});
