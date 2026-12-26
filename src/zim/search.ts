import type { RetrievedContext } from '../onebox/types';
import type { DirEntry, ZimArchive } from './archive';
import { queryTerms, tokenize } from './fulltext';
import { articleText } from './text';

/**
 * Factual lookups in offline collections, by article title: the search phrase from the
 * Wikipedia tool ("invented the telephone") is tried as a title whole, then in shorter runs of
 * its words, longest first, in the capitalisations encyclopedia titles use and singular as
 * well as plural. Disambiguation pages give way to a real article. Prefixes come last, so
 * "photosynth" still finds Photosynthesis.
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

/**
 * "ada lovelace" as titles are written: "Ada lovelace", "Ada Lovelace", and as typed. A short
 * single word is also tried in capitals, for abbreviations ("dna" → "DNA").
 */
export function capitalisations(phrase: string): string[] {
  const first = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  const title = phrase.replace(/(^|[\s(-])(\p{Ll})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
  const caps = /^\p{L}{2,5}$/u.test(phrase) ? [phrase.toUpperCase()] : [];
  return [...new Set([first, title, phrase, ...caps])];
}

/**
 * The phrase with its last word made singular, the way encyclopedia titles are written
 * ("volcanoes" → "volcano", "black holes" → "black hole", "galaxies" → "galaxy"). Several guesses
 * where English is ambiguous; the caller keeps the first that names an article.
 */
export function singulars(phrase: string): string[] {
  const m = /^(.*?)(\p{L}+)$/u.exec(phrase);
  if (!m) return [];
  const [, head = '', word = ''] = m;
  const lower = word.toLowerCase();
  if (lower.length < 4 || /(?:ss|us|is)$/.test(lower)) return [];
  const out: string[] = [];
  if (lower.endsWith('ies')) out.push(`${word.slice(0, -3)}y`);
  if (/(?:oes|ses|xes|zes|ches|shes)$/.test(lower)) out.push(word.slice(0, -2));
  if (lower.endsWith('s')) out.push(word.slice(0, -1));
  return [...new Set(out)].map((w) => head + w);
}

async function findExact(archive: ZimArchive, phrase: string): Promise<DirEntry | null> {
  for (const variant of capitalisations(phrase)) {
    // Wikipedia-style paths are titles with underscores, and the path index includes redirects.
    const byPath = await archive.findByPath(variant.replace(/ /g, '_'));
    if (byPath?.mime === 'text/html') return byPath;
    const byTitle = await archive.findByTitle(variant);
    if (byTitle?.mime === 'text/html') return byTitle;
  }
  return null;
}

async function findArticle(archive: ZimArchive, phrase: string): Promise<DirEntry | null> {
  for (const p of [phrase, ...singulars(phrase)]) {
    const e = await findExact(archive, p);
    if (e) return e;
  }
  return null;
}

/**
 * A page that only lists articles a word may mean ("Mercury may refer to: …"): Wikipedia's
 * disambiguation box, or an opening sentence that introduces a list. Links to such pages carry
 * a class too (`mw-disambig`), so classes on links don't count, nor does "may mean" in prose.
 */
export function isDisambiguation(html: string): boolean {
  if (/\bid="disambigbox"|\bclass="[^"]*\b(?:disambigbox|dmbox-disambig)\b/i.test(html)) return true;
  return /^[^.:]{0,120}\bmay (?:also )?(?:refer to|mean|stand for)(?: one of the following)?\s*:/i.test(articleText(html, 300));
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
  {
    limit = 3,
    chars = 1200,
    signal,
    ranked,
  }: {
    limit?: number;
    chars?: number;
    signal?: AbortSignal;
    /** Entry numbers of the articles a collection's word index ranks best for the query, if it has one. */
    ranked?: (target: SearchTarget, query: string, limit: number, signal?: AbortSignal) => Promise<number[]>;
  } = {},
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
  /** Disambiguation pages found on the way: used only if nothing better turns up. */
  const lists: { target: SearchTarget; entry: DirEntry; html: string }[] = [];
  const keep = (target: SearchTarget, entry: DirEntry, html: string): boolean => {
    const text = articleText(html, chars);
    if (!text) return false;
    passages.push({ title: entry.title, text, url: articleUrl(target.id, entry.path) });
    from.push(target.title);
    return true;
  };
  /**
   * Read a match into a passage at once, so only articles that read count: one that fails
   * doesn't take a place, or stop a shorter title elsewhere from answering. With `exact`, a
   * disambiguation page is set aside instead, in case a real article turns up.
   */
  const take = async (target: SearchTarget, entry: DirEntry, exact = false): Promise<boolean> => {
    const key = `${target.id}/${entry.index}`;
    if (seen.has(key) || full()) return false;
    seen.add(key);
    const article = await attempt(target, () => target.archive.read(entry));
    if (!article) return false;
    const html = new TextDecoder().decode(article.data);
    if (exact && isDisambiguation(html)) {
      lists.push({ target, entry, html });
      return false;
    }
    const kept = keep(target, entry, html);
    // Let the page draw between articles: reading one can take a moment on a phone.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return kept;
  };
  const candidates = titleCandidates(query);
  const words = (s: string) => s.split(' ').length;
  let best = 0;
  /** How many of the question's words the best title covers, counted as the index counts them. */
  let covered = 0;
  for (const phrase of candidates) {
    // The longest runs that name articles are the answer; shorter ones are parts of them
    // ("Graham Bell" inside "Alexander Graham Bell").
    if (best && words(phrase) < best) break;
    for (const target of healthy()) {
      if (full()) break;
      const e = await attempt(target, () => findArticle(target.archive, phrase));
      if (e && (await take(target, e, true))) {
        best ||= words(phrase);
        // The title that covers most of the question decides whether the index is needed.
        const inTitle = new Set(tokenize(phrase));
        covered = Math.max(covered, queryTerms(query).filter((t) => inTitle.has(t)).length);
      }
    }
  }
  // The word index, where one was built: when no article is named after the question's words, or
  // the best title covers less than half of them ("largest hot desert in the world" finds only
  // Desert by title; Sahara is the answer). Its articles then come before the titles'.
  const asked = queryTerms(query).length;
  if (ranked && (!passages.length || covered * 2 < asked)) {
    const byTitle = passages.splice(0);
    const byTitleFrom = from.splice(0);
    for (const target of healthy()) {
      if (full()) break;
      // The index is optional: one that can't be read leaves the collection to title search.
      const found = await ranked(target, query, limit, signal).catch(() => null);
      for (const i of found ?? []) {
        if (full()) break;
        const e = await attempt(target, () => target.archive.entry(i));
        if (e && e.mime === 'text/html') await take(target, e);
      }
    }
    byTitle.forEach((p, i) => {
      if (passages.length < limit) {
        passages.push(p);
        from.push(byTitleFrom[i]!);
      }
    });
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
  if (!passages.length) for (const l of lists) if (!full()) keep(l.target, l.entry, l.html);
  if (!passages.length && targets.length && broken.size === targets.length) throw broken.values().next().value;
  const skipped = targets.filter((t) => broken.has(t.id)).map((t) => t.title);
  return { tool: 'knowledge', query, passages, from, skipped };
}
