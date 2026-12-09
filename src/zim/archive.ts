import { decompress } from 'fzstd';

/**
 * A reader for ZIM files, the format Kiwix uses for offline Wikipedia and other collections
 * (https://wiki.openzim.org/wiki/ZIM_file_format). It reads only the bytes it needs, so a file of
 * many gigabytes can be searched without loading it: a lookup reads a few dozen small ranges
 * (pointer lists and directory entries) and one compressed cluster per article.
 *
 * Clusters compressed with zstd (every ZIM published since 2021) and uncompressed ones are
 * supported. Older files that use xz are reported as unsupported.
 */

/** Random access to the file's bytes: a Blob (a picked file or one in the Origin Private File System) or, in tests, memory. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function blobSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  };
}

export function memorySource(bytes: Uint8Array): ByteSource {
  return { size: bytes.length, read: async (offset, length) => bytes.subarray(offset, offset + length) };
}

export class ZimError extends Error {}

const MAGIC = 72173914;
const REDIRECT = 0xffff;
/** Link targets and deleted entries: in the index, but with no content. */
const NO_CONTENT = 0xfffd;

export interface Header {
  major: number;
  minor: number;
  entryCount: number;
  clusterCount: number;
  pathPtrPos: number;
  /** The title index of older files; newer ones keep it in an entry instead (see `titleIndex`). */
  titlePtrPos?: number;
  clusterPtrPos: number;
  mimeListPos: number;
  mainPage: number;
  checksumPos: number;
}

export interface DirEntry {
  index: number;
  namespace: string;
  path: string;
  /** The entry's title; its path when it has none of its own. */
  title: string;
  /** Index of the entry this one points to, for redirects. */
  redirect?: number;
  mime?: string;
  cluster?: number;
  blob?: number;
}

/** Entry numbers in title order: in the file at `pos`, or read into `bytes`. */
interface TitleIndex {
  pos?: number;
  bytes?: Uint8Array;
  count: number;
}

export interface Article {
  path: string;
  title: string;
  mime: string;
  data: Uint8Array;
}

const utf8 = new TextDecoder();
const encoder = new TextEncoder();

/** Like `u64`, but undefined for a field the file leaves unset (all ones) or can't hold. */
function optionalU64(view: DataView, at: number): number | undefined {
  const n = view.getBigUint64(at, true);
  return n > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(n);
}

function u64(view: DataView, at: number): number {
  const n = view.getBigUint64(at, true);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZimError('This file is too large to read.');
  return Number(n);
}

/** Compare byte strings the way the ZIM indexes are sorted. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

export class ZimArchive {
  readonly header: Header;
  private readonly source: ByteSource;
  private readonly mimes: string[];
  /** Recently used clusters, decompressed: articles near each other often share one. */
  private readonly clusters = new Map<number, Promise<Uint8Array[]>>();
  private static readonly CLUSTER_CACHE = 4;

  private constructor(source: ByteSource, header: Header, mimes: string[]) {
    this.source = source;
    this.header = header;
    this.mimes = mimes;
  }

  static async open(source: ByteSource): Promise<ZimArchive> {
    if (source.size < 80) throw new ZimError('This isn’t a ZIM file.');
    const head = await source.read(0, 80);
    const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (v.getUint32(0, true) !== MAGIC) throw new ZimError('This isn’t a ZIM file.');
    const header: Header = {
      major: v.getUint16(4, true),
      minor: v.getUint16(6, true),
      entryCount: v.getUint32(24, true),
      clusterCount: v.getUint32(28, true),
      pathPtrPos: u64(v, 32),
      titlePtrPos: optionalU64(v, 40),
      clusterPtrPos: u64(v, 48),
      mimeListPos: u64(v, 56),
      mainPage: v.getUint32(64, true),
      checksumPos: u64(v, 72),
    };
    if (header.major !== 5 && header.major !== 6) throw new ZimError(`ZIM version ${header.major} isn’t supported.`);
    const end = header.checksumPos || source.size;
    for (const pos of [header.pathPtrPos, header.clusterPtrPos, header.mimeListPos]) {
      if (pos < 80 || pos > end) throw new ZimError('This ZIM file is damaged.');
    }
    if (header.titlePtrPos !== undefined && (header.titlePtrPos < 80 || header.titlePtrPos > end)) {
      header.titlePtrPos = undefined;
    }
    // The MIME list: zero-terminated strings, ending with an empty one. Rarely more than a few hundred bytes.
    const raw = await source.read(header.mimeListPos, Math.min(4096, header.pathPtrPos - header.mimeListPos));
    const mimes: string[] = [];
    let start = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== 0) continue;
      if (i === start) break;
      mimes.push(utf8.decode(raw.subarray(start, i)));
      start = i + 1;
    }
    return new ZimArchive(source, header, mimes);
  }

  /** Where articles live: `C` in current files, `A` in files from before 2021. */
  get contentNamespace(): string {
    return this.header.major === 6 && this.header.minor >= 1 ? 'C' : 'A';
  }

  private async u64At(pos: number): Promise<number> {
    const b = await this.source.read(pos, 8);
    return u64(new DataView(b.buffer, b.byteOffset, 8), 0);
  }

  private async u32At(pos: number): Promise<number> {
    const b = await this.source.read(pos, 4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  }

  /** The directory entry at `index` in path order. */
  async entry(index: number): Promise<DirEntry> {
    if (index < 0 || index >= this.header.entryCount) throw new ZimError('Entry out of range.');
    const at = await this.u64At(this.header.pathPtrPos + index * 8);
    // Fixed part plus path and title; long titles are read again with room for them.
    for (let len = 512; ; len *= 4) {
      const b = await this.source.read(at, Math.min(len, this.source.size - at));
      const parsed = this.parseEntry(index, b);
      if (parsed) return parsed;
      if (at + len >= this.source.size || len > 1 << 20) throw new ZimError('This ZIM file is damaged.');
    }
  }

  private parseEntry(index: number, b: Uint8Array): DirEntry | null {
    if (b.length < 12) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const mime = v.getUint16(0, true);
    const namespace = String.fromCharCode(b[3]!);
    let p = 8;
    const e: DirEntry = { index, namespace, path: '', title: '' };
    if (mime === REDIRECT) {
      e.redirect = v.getUint32(p, true);
      p += 4;
    } else {
      if (b.length < 16) return null;
      e.cluster = v.getUint32(p, true);
      e.blob = v.getUint32(p + 4, true);
      p += 8;
      if (mime < NO_CONTENT) e.mime = this.mimes[mime] ?? 'application/octet-stream';
    }
    const pathEnd = b.indexOf(0, p);
    if (pathEnd < 0) return null;
    const titleEnd = b.indexOf(0, pathEnd + 1);
    if (titleEnd < 0) return null;
    e.path = utf8.decode(b.subarray(p, pathEnd));
    e.title = utf8.decode(b.subarray(pathEnd + 1, titleEnd)) || e.path;
    return e;
  }

  private titles: Promise<TitleIndex> | null = null;

  /**
   * Entry numbers in title order (namespace, then title, byte by byte). Older files point to
   * the list from the header; newer ones store it as an entry under `X/listing/titleOrdered/`,
   * normally in an uncompressed cluster, so it's read in place a few bytes at a time.
   */
  private titleIndex(): Promise<TitleIndex> {
    this.titles ??= this.findTitleIndex();
    return this.titles;
  }

  private async findTitleIndex(): Promise<TitleIndex> {
    if (this.header.titlePtrPos !== undefined) return { pos: this.header.titlePtrPos, count: this.header.entryCount };
    // v0 lists every entry; v1, all that some files carry, only the articles (no redirects).
    const e =
      (await this.findInNamespace('X', 'listing/titleOrdered/v0')) ??
      (await this.findInNamespace('X', 'listing/titleOrdered/v1'));
    if (!e || e.cluster === undefined || e.blob === undefined) throw new ZimError('This ZIM file has no title index.');
    const inPlace = await this.blobPosition(e.cluster, e.blob);
    if (inPlace) return { pos: inPlace.pos, count: Math.floor(inPlace.length / 4) };
    const bytes = await this.blob(e.cluster, e.blob);
    return { bytes, count: Math.floor(bytes.length / 4) };
  }

  private async titleCount(): Promise<number> {
    return (await this.titleIndex()).count;
  }

  /** The entry at `rank` in title order. */
  private async entryByTitleRank(rank: number): Promise<DirEntry> {
    const t = await this.titleIndex();
    const index = t.bytes
      ? new DataView(t.bytes.buffer, t.bytes.byteOffset, t.bytes.byteLength).getUint32(rank * 4, true)
      : await this.u32At(t.pos! + rank * 4);
    return this.entry(index);
  }

  /** Where blob `blob` of an uncompressed cluster sits in the file; null for a compressed cluster. */
  private async blobPosition(cluster: number, blob: number): Promise<{ pos: number; length: number } | null> {
    const start = await this.u64At(this.header.clusterPtrPos + cluster * 8);
    const info = (await this.source.read(start, 1))[0]!;
    if ((info & 0x0f) > 1) return null;
    const wide = (info & 0x10) !== 0;
    const size = wide ? 8 : 4;
    const offs = await this.source.read(start + 1 + blob * size, size * 2);
    const v = new DataView(offs.buffer, offs.byteOffset, offs.byteLength);
    const from = wide ? u64(v, 0) : v.getUint32(0, true);
    const to = wide ? u64(v, 8) : v.getUint32(4, true);
    if (to < from) throw new ZimError('This ZIM file is damaged.');
    return { pos: start + 1 + from, length: to - from };
  }

  /** The entry at `path` in `namespace`, by binary search of the path order. */
  private async findInNamespace(namespace: string, path: string): Promise<DirEntry | null> {
    const key = encoder.encode(namespace + path);
    let lo = 0;
    let hi = this.header.entryCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const e = await this.entry(mid);
      if (compareBytes(encoder.encode(e.namespace + e.path), key) < 0) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= this.header.entryCount) return null;
    const e = await this.entry(lo);
    return e.namespace === namespace && e.path === path ? e : null;
  }

  /** The first rank in title order whose namespace and title are not below `key`. */
  private async lowerBound(namespace: string, title: string): Promise<number> {
    const key = encoder.encode(namespace + title);
    let lo = 0;
    let hi = await this.titleCount();
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const e = await this.entryByTitleRank(mid);
      if (compareBytes(encoder.encode(e.namespace + e.title), key) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** The article titled exactly `title` (case and all), following redirects. */
  async findByTitle(title: string): Promise<DirEntry | null> {
    const ns = this.contentNamespace;
    const rank = await this.lowerBound(ns, title);
    if (rank >= (await this.titleCount())) return null;
    const e = await this.entryByTitleRank(rank);
    if (e.namespace !== ns || e.title !== title) return null;
    return this.resolve(e);
  }

  /** Up to `limit` articles whose titles start with `prefix`, in title order, redirects followed. */
  async titlesStartingWith(prefix: string, limit: number): Promise<DirEntry[]> {
    const ns = this.contentNamespace;
    const out: DirEntry[] = [];
    const seen = new Set<number>();
    // Redirects can repeat a target: look a little further than `limit` so they don't crowd it out.
    const count = await this.titleCount();
    for (let rank = await this.lowerBound(ns, prefix), looked = 0; rank < count && looked < limit * 4; rank++, looked++) {
      const e = await this.entryByTitleRank(rank);
      if (e.namespace !== ns || !e.title.startsWith(prefix)) break;
      const target = await this.resolve(e);
      if (!target || seen.has(target.index)) continue;
      seen.add(target.index);
      out.push(target);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** The entry behind `e`'s redirects, or null for a loop or an entry with no content. */
  async resolve(e: DirEntry): Promise<DirEntry | null> {
    let cur = e;
    for (let hops = 0; cur.redirect !== undefined; hops++) {
      if (hops > 8) return null;
      cur = await this.entry(cur.redirect);
    }
    return cur.mime === undefined ? null : cur;
  }

  /** The article at `path` in the content namespace, redirects followed. */
  async findByPath(path: string): Promise<DirEntry | null> {
    const e = await this.findInNamespace(this.contentNamespace, path);
    return e ? this.resolve(e) : null;
  }

  /** The main page, if the file names one. */
  async mainEntry(): Promise<DirEntry | null> {
    if (this.header.mainPage === 0xffffffff) return null;
    return this.resolve(await this.entry(this.header.mainPage));
  }

  /** A metadata value such as `Title`, `Language` or `Date`. */
  async metadata(name: string): Promise<string | null> {
    const e = await this.findInNamespace('M', name);
    if (!e || e.cluster === undefined || e.blob === undefined) return null;
    return utf8.decode(await this.blob(e.cluster, e.blob));
  }

  /** The content of an entry with content. */
  async read(e: DirEntry): Promise<Article> {
    if (e.cluster === undefined || e.blob === undefined || !e.mime) throw new ZimError('This entry has no content.');
    return { path: e.path, title: e.title, mime: e.mime, data: await this.blob(e.cluster, e.blob) };
  }

  private async blob(cluster: number, blob: number): Promise<Uint8Array> {
    const blobs = await this.cluster(cluster);
    const b = blobs[blob];
    if (!b) throw new ZimError('This ZIM file is damaged.');
    return b;
  }

  private cluster(n: number): Promise<Uint8Array[]> {
    let p = this.clusters.get(n);
    if (p) {
      // Most recently used goes last.
      this.clusters.delete(n);
      this.clusters.set(n, p);
      return p;
    }
    p = this.loadCluster(n);
    this.clusters.set(n, p);
    p.catch(() => this.clusters.delete(n));
    while (this.clusters.size > ZimArchive.CLUSTER_CACHE) this.clusters.delete(this.clusters.keys().next().value!);
    return p;
  }

  private async loadCluster(n: number): Promise<Uint8Array[]> {
    if (n >= this.header.clusterCount) throw new ZimError('This ZIM file is damaged.');
    const start = await this.u64At(this.header.clusterPtrPos + n * 8);
    const end =
      n + 1 < this.header.clusterCount
        ? await this.u64At(this.header.clusterPtrPos + (n + 1) * 8)
        : this.header.checksumPos || this.source.size;
    if (end <= start || end > this.source.size) throw new ZimError('This ZIM file is damaged.');
    const raw = await this.source.read(start, end - start);
    const info = raw[0]!;
    const compression = info & 0x0f;
    const wide = (info & 0x10) !== 0;
    let data: Uint8Array;
    if (compression === 0 || compression === 1) data = raw.subarray(1);
    else if (compression === 5) data = decompress(raw.subarray(1));
    else if (compression === 4) throw new ZimError('This ZIM file uses xz compression, which EdgeChat can’t read yet. Newer files use zstd.');
    else throw new ZimError('This ZIM file uses a compression EdgeChat doesn’t know.');
    return splitBlobs(data, wide);
  }
}

/** A decompressed cluster: a list of offsets (the first says how many), then the blobs. */
function splitBlobs(data: Uint8Array, wide: boolean): Uint8Array[] {
  const size = wide ? 8 : 4;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const at = (i: number) => (wide ? u64(v, i * size) : v.getUint32(i * size, true));
  if (data.length < size) return [];
  const first = at(0);
  const count = first / size - 1;
  if (!Number.isInteger(count) || count < 0 || first > data.length) throw new ZimError('This ZIM file is damaged.');
  const blobs: Uint8Array[] = [];
  let prev = first;
  for (let i = 1; i <= count; i++) {
    const next = at(i);
    if (next < prev || next > data.length) throw new ZimError('This ZIM file is damaged.');
    blobs.push(data.subarray(prev, next));
    prev = next;
  }
  return blobs;
}
