import type { RetrievedContext } from '../onebox/types';
import type { DirEntry, ZimArchive } from './archive';
import { articleText } from './text';

/**
 * Factual lookups in offline collections, by article title: the search phrase from the
 * Wikipedia tool ("invented the telephone") is tried as a title whole, then in shorter runs of
 * its words, longest first, in the capitalisations encyclopedia titles use. Prefixes come last,
 * so "photosynth" still finds Photosynthesis.
 */

export interface SearchTarget {
  id: string;
  title: string;
  archive: ZimArchive;
}

const STOP = new Set(
  'a an the of in on at to for from by with about is are was were be been being do does did who what when where which why how and or invented discovered made built wrote founded created'.split(
    ' ',
  ),
);

/** Runs of the query's words worth trying as titles, longest first. */
export function titleCandidates(query: string): string[] {
  const words = query
    .replace(/[?!.,;:"“”]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (let len = Math.min(words.length, 6); len >= 1; len--) {
    for (let i = 0; i + len <= words.length; i++) {
      const run = words.slice(i, i + len);
      // A run that starts or ends on a filler word is never a better title than the run without it.
      if (STOP.has(run[0]!.toLowerCase()) || STOP.has(run.at(-1)!.toLowerCase())) continue;
      out.push(run.join(' '));
    }
  }
  return [...new Set(out)];
}

/** "ada lovelace" as titles are written: "Ada lovelace", "Ada Lovelace", and as typed. */
export function capitalisations(phrase: string): string[] {
  const first = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  const title = phrase.replace(/(^|[\s(-])(\p{Ll})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
  return [...new Set([first, title, phrase])];
}

async function findArticle(archive: ZimArchive, phrase: string): Promise<DirEntry | null> {
  for (const variant of capitalisations(phrase)) {
    // Wikipedia-style paths are titles with underscores, and the path index includes redirects.
    const byPath = await archive.findByPath(variant.replace(/ /g, '_'));
    if (byPath?.mime === 'text/html') return byPath;
    const byTitle = await archive.findByTitle(variant);
    if (byTitle?.mime === 'text/html') return byTitle;
  }
  return null;
}

export function articleUrl(collectionId: string, path: string): string {
  return `#knowledge/${encodeURIComponent(collectionId)}/${encodeURIComponent(path)}`;
}

/** An article from an offline collection, as a source link names it: `#knowledge/<id>/<path>`. */
export interface ArticleRef {
  collection: string;
  path: string;
}

export function parseArticleHash(hash: string): ArticleRef | null {
  const m = /^#?knowledge\/([^/]+)\/(.+)$/.exec(hash);
  if (!m) return null;
  try {
    return { collection: decodeURIComponent(m[1]!), path: decodeURIComponent(m[2]!) };
  } catch {
    return null;
  }
}

/**
 * Up to `limit` articles for `query` across the collections, as passages for the model, each
 * with a link that opens the article inside EdgeChat. `skipped` names the collections that
 * couldn't be read, so a reply can say so rather than that nothing was there.
 */
export async function searchCollections(
  targets: SearchTarget[],
  query: string,
  { limit = 3, chars = 1200, signal }: { limit?: number; chars?: number; signal?: AbortSignal } = {},
): Promise<RetrievedContext & { from: string[]; skipped: string[] }> {
  // A collection that can't be read (damaged, or cut short) is left out, and the others still
  // answer. Only when every one fails, with nothing found, is that an error.
  const broken = new Map<string, unknown>();
  const healthy = () => targets.filter((t) => !broken.has(t.id));
  const attempt = async <T>(target: SearchTarget, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      broken.set(target.id, err);
      return null;
    }
  };
  const passages: RetrievedContext['passages'] = [];
  /** Which collection each passage came from, by title. */
  const from: string[] = [];
  const seen = new Set<string>();
  const full = () => !!signal?.aborted || passages.length >= limit;
  /**
   * Read a match into a passage at once, so only articles that read count: one that fails
   * doesn't take a place, or stop a shorter title elsewhere from answering.
   */
  const take = async (target: SearchTarget, entry: DirEntry): Promise<boolean> => {
    const key = `${target.id}/${entry.index}`;
    if (seen.has(key) || full()) return false;
    seen.add(key);
    const article = await attempt(target, () => target.archive.read(entry));
    if (!article) return false;
    const text = articleText(new TextDecoder().decode(article.data), chars);
    if (!text) return false;
    passages.push({ title: entry.title, text, url: articleUrl(target.id, entry.path) });
    from.push(target.title);
    // Let the page draw between articles: reading one can take a moment on a phone.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return true;
  };
  const candidates = titleCandidates(query);
  const words = (s: string) => s.split(' ').length;
  let best = 0;
  for (const phrase of candidates) {
    // The longest runs that name articles are the answer; shorter ones are parts of them
    // ("Graham Bell" inside "Alexander Graham Bell").
    if (best && words(phrase) < best) break;
    for (const target of healthy()) {
      if (full()) break;
      const e = await attempt(target, () => findArticle(target.archive, phrase));
      if (e && (await take(target, e))) best ||= words(phrase);
    }
  }
  if (!passages.length && candidates[0]) {
    for (const target of healthy()) {
      for (const variant of capitalisations(candidates[0])) {
        if (full() || broken.has(target.id)) break;
        const entries = await attempt(target, () => target.archive.titlesStartingWith(variant, limit));
        for (const e of entries ?? []) if (e.mime === 'text/html') await take(target, e);
      }
    }
  }
  if (!passages.length && targets.length && broken.size === targets.length) throw broken.values().next().value;
  const skipped = targets.filter((t) => broken.has(t.id)).map((t) => t.title);
  return { tool: 'knowledge', query, passages, from, skipped };
}
