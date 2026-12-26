/**
 * A word index over an offline collection, built on the device: each article's title and its
 * opening sentences, so a question that doesn't name its subject ("who invented the telephone",
 * "largest desert in the world") still finds the articles that answer it. Kiwix files carry a
 * Xapian index, but reading Xapian's format in the browser would mean porting most of it.
 *
 * The index is a map from word to the articles it appears in. Each posting is the article's entry
 * number times two, plus one when the word is in the title, which weighs more.
 */
import type { ZimArchive } from './archive';
import { articleText } from './text';

/** Bumped when the format or the words kept change, so old indexes are built again. */
export const INDEX_VERSION = 2;
/** How much of each article is indexed, after its title. */
export const OPENING_CHARS = 400;
/** Larger collections would take too long and too much memory to index in a browser tab. */
export const MAX_INDEXED_ARTICLES = 300_000;
const TOO_LARGE = 'This collection is too large to index on this device; it’s still searched by title.';

const STOP = new Set(
  (
    'a an and are as at be been being but by can could did do does for from had has have he her his how i if in into is it its ' +
    'me my no not of on or our she so than that the their them then there these they this those to too us was we were what when ' +
    'where which who whom whose why will with would you your about after also all any because before between both during each ' +
    'few more most other over same some such through under until up very just tell know called named'
  ).split(' '),
);

/** Scripts written without spaces between words: Chinese, Japanese, Thai, Lao, Khmer, Myanmar. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
let segmenter: Intl.Segmenter | null | undefined;
/** The browser's word splitter, where it has one (Safari 14.1+, every current browser). */
function words(run: string): string[] {
  segmenter ??= typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
  if (!segmenter) return [run];
  const out: string[] = [];
  for (const s of segmenter.segment(run)) if (s.isWordLike) out.push(s.segment);
  return out;
}

/**
 * Folded, split into words, stop words out, and plurals cut to a stem ("volcanoes" → "volcano").
 * A run in a script written without spaces ("长城是中国古代的军事防御工程") is split into its words
 * first, the same way for an article and a question, so "长城" finds it.
 */
/** The words of a question that the index looks up: each once, at most twelve. */
export function queryTerms(query: string): string[] {
  return [...new Set(tokenize(query))].slice(0, 12);
}

export function tokenize(text: string): string[] {
  const runs = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // NFD splits some kana and Hangul; put them back together before splitting into words.
    .normalize('NFC')
    .split(/[^\p{L}\p{N}\p{M}]+/u);
  const out: string[] = [];
  for (const run of runs) {
    for (const w of UNSPACED.test(run) ? words(run) : [run]) {
      if (w.length < 2 || w.length > 40 || STOP.has(w)) continue;
      out.push(stem(w));
    }
  }
  return out;
}

/** A light stem: enough that "deserts" finds "desert" and "countries" finds "country". */
export function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ches|shes|xes|sses|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export interface BuildProgress {
  done: number;
  total: number;
}

export interface BuiltIndex {
  postings: Map<string, number[]>;
  /** How many articles were indexed, for weighing rare words. */
  articles: number;
}

/**
 * Read every article (HTML, not a redirect) in path order, which keeps neighbours in the same
 * compressed cluster, and index its title and opening. Stops early with `signal`.
 */
export async function buildIndex(
  archive: ZimArchive,
  { onProgress, signal, openingChars = OPENING_CHARS }: { onProgress?: (p: BuildProgress) => void; signal?: AbortSignal; openingChars?: number } = {},
): Promise<BuiltIndex> {
  const total = archive.header.entryCount;
  // Refuse a collection that's too large before reading it, where the file says how many articles
  // it has (Kiwix files do, in M/Counter: "text/html=12345;image/webp=…"). Without that count, the
  // build stops instead once it has read more articles than fit.
  const html = htmlCount(await archive.metadata('Counter').catch(() => null));
  if (html !== null && html > MAX_INDEXED_ARTICLES) throw new Error(TOO_LARGE);
  const ns = archive.contentNamespace;
  const postings = new Map<string, number[]>();
  let articles = 0;
  const add = (term: string, value: number) => {
    const list = postings.get(term);
    if (!list) postings.set(term, [value]);
    // One posting per article: the title's, when the word is in both.
    else if (list.at(-1)! >> 1 !== value >> 1) list.push(value);
  };
  for (let i = 0; i < total; i++) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    if (i % 500 === 0) {
      onProgress?.({ done: i, total });
      // Let messages (a stop) through.
      await new Promise((r) => setTimeout(r, 0));
    }
    const e = await archive.entry(i);
    if (e.namespace !== ns || e.redirect !== undefined || e.mime !== 'text/html') continue;
    let opening = '';
    try {
      opening = articleText(new TextDecoder().decode((await archive.read(e)).data), openingChars);
    } catch {
      // An article that can't be read is indexed by its title alone.
    }
    articles++;
    for (const t of new Set(tokenize(e.title))) add(t, i * 2 + 1);
    for (const t of new Set(tokenize(opening))) add(t, i * 2);
    if (articles > MAX_INDEXED_ARTICLES) throw new Error(TOO_LARGE);
  }
  onProgress?.({ done: total, total });
  return { postings, articles };
}

/** The article count in a ZIM `Counter` value, or null when it has none. */
export function htmlCount(counter: string | null): number | null {
  const m = counter?.match(/(?:^|;)text\/html=(\d+)/);
  return m ? Number(m[1]) : null;
}

/**
 * The best articles for `query`: each word that matches adds its rarity (fewer articles, more
 * weight), three times over in a title. Articles must match at least half the query's words.
 * `lookup` reads one word's postings from wherever the index is kept.
 */
export async function searchIndex(
  lookup: (term: string) => Promise<ArrayLike<number> | null | undefined>,
  articles: number,
  query: string,
  limit = 3,
  signal?: AbortSignal,
): Promise<number[]> {
  const terms = queryTerms(query);
  if (!terms.length || !articles) return [];
  if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  const lists = await Promise.all(terms.map(async (t) => ({ t, list: (await lookup(t)) ?? [] })));
  const scores = new Map<number, { score: number; hits: number }>();
  // This runs on the page: let it draw between slices of work, and stop when the search does.
  let sinceYield = 0;
  const pause = async () => {
    if (++sinceYield < YIELD_EVERY) return;
    sinceYield = 0;
    await new Promise((r) => setTimeout(r, 0));
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  };
  if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  for (const { list } of lists) {
    if (!list.length) continue;
    // Words in most articles say little ("century", "known").
    const idf = Math.log(1 + articles / list.length);
    for (let k = 0; k < list.length; k++) {
      await pause();
      const v = list[k]!;
      const entry = v >> 1;
      const s = scores.get(entry) ?? { score: 0, hits: 0 };
      s.score += idf * (v & 1 ? 3 : 1);
      s.hits++;
      scores.set(entry, s);
    }
  }
  const need = Math.max(1, Math.ceil(terms.length / 2));
  // Keep only the best `limit` while walking the scores, rather than sorting every match.
  const best: [number, number][] = [];
  const better = (a: [number, number], b: [number, number]) => a[1] > b[1] || (a[1] === b[1] && a[0] < b[0]);
  for (const [entry, s] of scores) {
    await pause();
    if (s.hits < need) continue;
    const c: [number, number] = [entry, s.score];
    if (best.length === limit && !better(c, best[limit - 1]!)) continue;
    let at = best.length;
    while (at > 0 && better(c, best[at - 1]!)) at--;
    best.splice(at, 0, c);
    if (best.length > limit) best.pop();
  }
  return best.map(([entry]) => entry);
}

/** Postings scored between pauses, so ranking a common word doesn't hold the page up. */
const YIELD_EVERY = 50_000;
