import { getJSON } from './net';
import type { RetrievedContext } from './types';

/**
 * Retrieval from Wikipedia for factual questions ("who was Ada Lovelace?", "when did the Berlin
 * Wall fall?"). Only the search phrase is sent, not the conversation. The model then answers
 * from the article introductions, citing them.
 */

const QUESTION =
  /^(?:who|what|when|where|which|how (?:tall|old|big|long|far|many|much|deep|high|large|fast|heavy)|tell me (?:about|more about)|what do you know about|explain|describe|history of|facts about|give me (?:some )?facts about)\b/i;

// Questions that are about the user or the chat, not the world.
const PERSONAL = /\b(i|me|my|mine|you|your|yours|we|us|our|this|that|it)\b/;

const STOP = new Set(
  'a an the of in on at to for from by with about is are was were be been being do does did who what when where which why how tell me more know some facts give history explain describe please there their it its and or'.split(
    ' ',
  ),
);

/** The search phrase for a factual question, or null if this doesn't look like one. */
export function detectLookup(message: string): string | null {
  const s = message.trim().replace(/[’]/g, "'");
  if (s.length > 160 || s.includes('\n')) return null;
  if (!QUESTION.test(s)) return null;
  const lower = s.toLowerCase().replace(/[?!.]+$/, '');
  // "what is the time", "what is 2+2" and the like belong to other tools.
  if (/\d\s*[-+*/^%]\s*\d/.test(lower)) return null;
  if (PERSONAL.test(lower.replace(/^(?:tell me|give me)\b/, ''))) return null;
  // Generic how-to and opinion questions don't need an encyclopedia.
  if (/\b(should|best way|recipe|write|poem|story|joke|code|function|difference between|vs\.?|versus)\b/.test(lower)) return null;
  const query = lower
    .replace(/^(?:who|what|when|where|which)(?:'s| is| was| are| were| did| does| do)?\s+/, '')
    .replace(/^(?:tell me (?:more )?about|what do you know about|explain|describe|history of|(?:give me )?(?:some )?facts about)\s+/, '')
    .replace(/^how (tall|old|big|long|far|many|much|deep|high|large|fast|heavy)\s+(?:is|was|are|were|did|does)?\s*/, '')
    .replace(/^(?:the|a|an)\s+/, '')
    .trim();
  const keywords = query.split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  if (!keywords.length) return null;
  return query;
}

interface WikiResponse {
  query?: {
    pages?: { pageid: number; title: string; index: number; extract?: string; fullurl?: string; missing?: boolean }[];
  };
}

function keywords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** Trim an extract to whole sentences within `max` characters. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf('. ');
  return end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

/**
 * Search Wikipedia and return the introductions of the best matching articles. Results whose
 * titles and text share no keyword with the question are dropped, so an off-topic article
 * doesn't mislead the model.
 */
export async function searchWikipedia(query: string, limit = 2): Promise<RetrievedContext> {
  try {
    return await searchArticles(query, limit);
  } catch (err) {
    // The search API is sometimes refused or rate limited when the page-summary API isn't, so
    // fall back to fetching an article by title.
    const passage = await summaryByTitle(query).catch(() => null);
    if (!passage) throw err;
    return { tool: 'wikipedia', query, passages: [passage] };
  }
}

interface Summary {
  type: string;
  title: string;
  extract?: string;
  content_urls?: { desktop?: { page?: string } };
}

/**
 * Look up an article by title, trying the whole phrase and then shorter prefixes ("berlin wall
 * fall" finds "Berlin Wall"). Browsers only get an answer for the exact title (the redirect from
 * other casings carries no CORS header), so try Title Case and then a capital first letter.
 */
async function summaryByTitle(query: string): Promise<{ title: string; text: string; url: string } | null> {
  const words = query.split(/\s+/).filter(Boolean);
  for (let n = words.length; n >= Math.max(1, words.length - 2); n--) {
    const phrase = words.slice(0, n);
    const titles = new Set([
      phrase.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('_'),
      (phrase.join('_').charAt(0).toUpperCase() + phrase.join('_').slice(1)),
    ]);
    for (const title of titles) {
      try {
        const s = await getJSON<Summary>(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
          'Wikipedia',
        );
        if (s.type === 'standard' && s.extract) {
          return {
            title: s.title,
            text: clip(s.extract, 1200),
            url: s.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(s.title)}`,
          };
        }
      } catch {
        // Not this title (404, or a redirect the browser can't follow); try the next.
      }
    }
  }
  return null;
}

async function searchArticles(query: string, limit: number): Promise<RetrievedContext> {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    origin: '*',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: '3',
    prop: 'extracts|info',
    exintro: '1',
    explaintext: '1',
    exlimit: '3',
    inprop: 'url',
    redirects: '1',
  });
  const data = await getJSON<WikiResponse>(`https://en.wikipedia.org/w/api.php?${params}`, 'Wikipedia');
  const want = new Set(keywords(query));
  const pages = (data.query?.pages ?? [])
    .filter((p) => !p.missing && p.extract && !/may refer to:?$/.test(p.extract.trim()))
    .sort((a, b) => a.index - b.index)
    .filter((p) => {
      const have = new Set([...keywords(p.title), ...keywords(p.extract?.slice(0, 600) ?? '')]);
      let hits = 0;
      for (const w of want) if (have.has(w)) hits++;
      return hits >= Math.min(2, want.size) || keywords(p.title).some((w) => want.has(w));
    })
    .slice(0, limit);
  return {
    tool: 'wikipedia',
    query,
    passages: pages.map((p) => ({
      title: p.title,
      text: clip(p.extract ?? '', 1200),
      url: p.fullurl ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
    })),
  };
}
