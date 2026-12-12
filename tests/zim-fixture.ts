import { zstdCompressSync } from 'node:zlib';

export interface Item {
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

export const enc = new TextEncoder();

/**
 * A small ZIM file. `modern` writes the current layout: articles in `C`, no title list in the
 * header, the title order in `X/listing/titleOrdered/v1` (articles only) in an uncompressed
 * cluster, and content compressed with zstd. Otherwise the pre-2021 layout: articles in `A`, the
 * title list from the header, uncompressed content with 64-bit blob offsets.
 */
export function buildZim(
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

export const html = (title: string, body: string) =>
  `<!DOCTYPE html><html><head><title>${title}</title><style>p{color:red}</style></head><body><h1>${title}</h1>${body}</body></html>`;

export function library(modern: boolean): Item[] {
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
