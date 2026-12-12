/**
 * The collections EdgeChat suggests, picked from the Kiwix library for answering questions:
 * text without pictures, introductions (`mini`) where the full articles are much bigger. Sizes
 * and dates here are a guide; the Knowledge screen asks Kiwix's catalog for the latest file of
 * each and shows its real size.
 */

export type Suits = 'try' | 'phone' | 'tablet' | 'desktop';

export interface CatalogEntry {
  /** Kiwix's name for the collection, e.g. `wikipedia_en_top`. */
  name: string;
  flavour?: 'mini' | 'nopic' | 'maxi';
  title: string;
  about: string;
  /** Approximate size in bytes, until the catalog says. */
  approxBytes: number;
  suits: Suits;
}

const MB = 1e6;
const GB = 1e9;

export const CATALOG: CatalogEntry[] = [
  {
    name: 'wikipedia_en_chemistry',
    flavour: 'mini',
    title: 'Chemistry by Wikipedia',
    about: 'Introductions to Wikipedia’s chemistry articles. Small enough to try offline knowledge on any device.',
    approxBytes: 23 * MB,
    suits: 'try',
  },
  {
    name: 'wiktionary_en-simple_all',
    flavour: 'nopic',
    title: 'Wiktionary in Simple English',
    about: 'A plain-English dictionary, for definitions offline.',
    approxBytes: 31 * MB,
    suits: 'try',
  },
  {
    name: 'wikipedia_en_medicine',
    flavour: 'mini',
    title: 'WikiMed, introductions',
    about: 'The opening of every medical article on Wikipedia: diseases, drugs, anatomy and procedures.',
    approxBytes: 174 * MB,
    suits: 'phone',
  },
  {
    name: 'wikivoyage_en_all',
    flavour: 'nopic',
    title: 'Wikivoyage',
    about: 'The free travel guide: places, getting around, what to see, without pictures.',
    approxBytes: 272 * MB,
    suits: 'phone',
  },
  {
    name: 'wikipedia_en_top',
    flavour: 'mini',
    title: 'Best of Wikipedia, introductions',
    about: 'The introductions of Wikipedia’s most-read articles. A good general encyclopedia for a phone.',
    approxBytes: 297 * MB,
    suits: 'phone',
  },
  {
    name: 'wikipedia_en-simple_all',
    flavour: 'mini',
    title: 'Simple English Wikipedia, introductions',
    about: 'Every article of the Simple English Wikipedia, introductions only, in plain language.',
    approxBytes: 530 * MB,
    suits: 'phone',
  },
  {
    name: 'wikipedia_en-simple_all',
    flavour: 'nopic',
    title: 'Simple English Wikipedia',
    about: 'Every article of the Simple English Wikipedia in full, without pictures.',
    approxBytes: 1.1 * GB,
    suits: 'tablet',
  },
  {
    name: 'wikipedia_en_medicine',
    flavour: 'nopic',
    title: 'WikiMed',
    about: 'Wikipedia’s medical articles in full, without pictures.',
    approxBytes: 1.05 * GB,
    suits: 'tablet',
  },
  {
    name: 'wikipedia_en_all',
    flavour: 'mini',
    title: 'Wikipedia, all introductions',
    about: 'The introduction of every article on the English Wikipedia: over six million of them.',
    approxBytes: 14.4 * GB,
    suits: 'tablet',
  },
  {
    name: 'wikipedia_en_all',
    flavour: 'nopic',
    title: 'Wikipedia, everything',
    about: 'Every article on the English Wikipedia in full, without pictures.',
    approxBytes: 52.7 * GB,
    suits: 'desktop',
  },
];

export const SUITS_LABEL: Record<Suits, string> = {
  try: 'Small, to try it out',
  phone: 'Fits a phone',
  tablet: 'For tablets and laptops',
  desktop: 'For desktops with room to spare',
};

export function entryKey(e: Pick<CatalogEntry, 'name' | 'flavour'>): string {
  return e.flavour ? `${e.name}_${e.flavour}` : e.name;
}

/** The latest file of a collection, as Kiwix's catalog describes it. */
export interface LiveFile {
  /** File name, e.g. `wikipedia_en_top_mini_2026-09.zim`. */
  file: string;
  bytes: number;
  date?: string;
  articles?: number;
  /** Kiwix's page for browsing it online. */
  page?: string;
}

/** Where catalog lookups go. Kiwix's own OPDS server; its answers allow any origin. */
export const CATALOG_HOST = 'https://opds.library.kiwix.org';
/** Kiwix's own download server: it allows browser downloads (CORS) and resuming (ranges). */
export const DOWNLOAD_HOST = 'https://mirror.download.kiwix.org';

/**
 * Pick the entry for `wanted` out of an OPDS feed (Atom XML from Kiwix's catalog). The feed is
 * someone else's data: only the few fields needed are read, and only a download link on Kiwix's
 * own server, to a file name of the expected shape, is accepted.
 */
export function parseCatalogFeed(xml: string, wanted: Pick<CatalogEntry, 'name' | 'flavour'>): LiveFile | null {
  let best: LiveFile | null = null;
  for (const [, body] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const field = (tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body!)?.[1]?.trim();
    if (field('name') !== wanted.name) continue;
    if ((field('flavour') || undefined) !== wanted.flavour) continue;
    const acq = /<link[^>]*rel="http:\/\/opds-spec\.org\/acquisition\/open-access"[^>]*>/.exec(body!)?.[0];
    const href = acq && /href="([^"]+)"/.exec(acq)?.[1];
    const length = acq && /length="(\d+)"/.exec(acq)?.[1];
    const m = href && /^https:\/\/[a-z.]*download\.kiwix\.org\/zim\/([a-z0-9][a-z0-9_.-]*\/)?([A-Za-z0-9][A-Za-z0-9_.-]*\.zim)(?:\.meta4)?$/.exec(href);
    if (!m || !length) continue;
    const page = /<link[^>]*type="text\/html"[^>]*href="(https:\/\/[a-z.]*kiwix\.org\/[^"]*)"/.exec(body!)?.[1];
    const issued = field('dc:issued') ?? field('updated');
    const articles = Number(field('articleCount'));
    const file: LiveFile = {
      file: `${m[1] ?? ''}${m[2]}`,
      bytes: Number(length),
      date: issued?.slice(0, 10),
      articles: Number.isFinite(articles) && articles > 0 ? articles : undefined,
      page,
    };
    // The same check the download itself makes, so nothing offered here is turned away there.
    if (!checkedDownloadUrl(downloadUrl(file))) continue;
    if (!best || (file.date ?? '') > (best.date ?? '')) best = file;
  }
  return best;
}

export function catalogUrl(e: Pick<CatalogEntry, 'name'>): string {
  return `${CATALOG_HOST}/catalog/v2/entries?name=${encodeURIComponent(e.name)}&count=20`;
}

export function downloadUrl(f: LiveFile): string {
  return `${DOWNLOAD_HOST}/zim/${f.file}`;
}

/** A ZIM file's path under `/zim/` on Kiwix's server: an optional folder, then a plain name. */
const ZIM_PATH = /^\/zim\/(?:[a-z0-9][a-z0-9_-]*\/)?[A-Za-z0-9][A-Za-z0-9_.-]*\.zim$/;

/**
 * The download address for `url` if it's a ZIM file on Kiwix's download server, rebuilt from
 * that server's own address; null for anything else (another host, a query, an odd path).
 */
export function checkedDownloadUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== DOWNLOAD_HOST || u.search || u.hash || u.username || u.password) return null;
  return ZIM_PATH.test(u.pathname) && !u.pathname.includes('..') ? `${DOWNLOAD_HOST}${u.pathname}` : null;
}

/** Ask Kiwix's catalog for the latest file of an entry. */
export async function fetchLiveFile(e: CatalogEntry, signal?: AbortSignal): Promise<LiveFile | null> {
  const res = await fetch(catalogUrl(e), { signal });
  if (!res.ok) throw new Error(`Kiwix’s catalog answered ${res.status}.`);
  return parseCatalogFeed(await res.text(), e);
}
