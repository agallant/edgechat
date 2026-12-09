import type { RetrievedContext } from '../onebox/types';
import type { DirEntry, ZimArchive } from './archive';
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

/** A page that only lists articles a word may mean ("Mercury may refer to: …"). */
export function isDisambiguation(html: string): boolean {
  if (/\b(?:id|class)="[^"]*disambig/i.test(html)) return true;
  return /\bmay (?:also )?(?:refer to|mean|stand for)\b/i.test(articleText(html, 300));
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
 * with a link that opens the article inside EdgeChat.
 */
async function readHtml(target: SearchTarget, entry: DirEntry): Promise<string> {
  return new TextDecoder().decode((await target.archive.read(entry)).data);
}

export async function searchCollections(
  targets: SearchTarget[],
  query: string,
  { limit = 3, chars = 1200, signal }: { limit?: number; chars?: number; signal?: AbortSignal } = {},
): Promise<RetrievedContext & { from: string[] }> {
  const found: { target: SearchTarget; entry: DirEntry }[] = [];
  const seen = new Set<string>();
  const add = (target: SearchTarget, entry: DirEntry) => {
    const key = `${target.id}/${entry.index}`;
    if (seen.has(key) || found.length >= limit) return;
    seen.add(key);
    found.push({ target, entry });
  };
  const candidates = titleCandidates(query);
  const words = (s: string) => s.split(' ').length;
  let best = 0;
  /** Disambiguation pages found on the way: used only if nothing better turns up. */
  const lists: { target: SearchTarget; entry: DirEntry }[] = [];
  for (const phrase of candidates) {
    // The longest runs that name articles are the answer; shorter ones are parts of them
    // ("Graham Bell" inside "Alexander Graham Bell").
    if (best && words(phrase) < best) break;
    for (const target of targets) {
      if (signal?.aborted || found.length >= limit) break;
      const e = await findArticle(target.archive, phrase);
      if (!e) continue;
      if (isDisambiguation(await readHtml(target, e))) {
        lists.push({ target, entry: e });
        continue;
      }
      add(target, e);
      best ||= words(phrase);
    }
  }
  if (!found.length && candidates[0]) {
    for (const target of targets) {
      for (const variant of capitalisations(candidates[0])) {
        if (signal?.aborted) break;
        for (const e of await target.archive.titlesStartingWith(variant, limit)) if (e.mime === 'text/html') add(target, e);
      }
    }
  }
  if (!found.length) for (const l of lists) add(l.target, l.entry);
  const passages = [];
  /** Which collection each passage came from, by title. */
  const from: string[] = [];
  for (const { target, entry } of found) {
    if (signal?.aborted) break;
    const html = await readHtml(target, entry);
    const text = articleText(html, chars);
    if (!text) continue;
    passages.push({ title: entry.title, text, url: articleUrl(target.id, entry.path) });
    from.push(target.title);
  }
  return { tool: 'knowledge', query, passages, from };
}
