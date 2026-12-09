/**
 * Hybrid search over note passages: BM25 keyword scores and embedding cosine similarity,
 * merged by reciprocal rank. Keywords catch exact names, numbers and codes that small embedding
 * models blur; embeddings catch paraphrases. Without embeddings (the model hasn't downloaded,
 * or the device is offline) it falls back to keywords alone.
 */

export interface Passage {
  noteId: string;
  title: string;
  text: string;
  /** Unit-length embedding, when one has been computed. */
  vector?: Float32Array;
}

export interface Hit extends Passage {
  score: number;
}

const STOP = new Set(
  (
    'a an and are as at be but by can could did do does for from had has have how i if in into is it its ' +
    'me my of on or our so than that the their them then there these they this to was we were what when ' +
    'where which who whom why will with would you your about tell say said please notes note find show ' +
    'according any all'
  ).split(' '),
);

export function terms(text: string): string[] {
  // Decompose accents, then drop the marks, so "Málaga" and "Malaga" are the same word.
  const words =
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w))).map(stem);
}

/** A very light stemmer: enough to match plurals and simple verb forms. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 3 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
  return s;
}

export interface SearchOptions {
  limit?: number;
  /** Cosine similarity a passage needs to count as relevant on meaning alone. */
  minCosine?: number;
  /** Cosine similarity that's enough when the passage also shares a keyword with the question. */
  minCosineWithWord?: number;
  /** Share of the question's keywords a passage needs to count as relevant on words alone. */
  minCoverage?: number;
}

/**
 * Thresholds measured with all-MiniLM-L6-v2 on ~400-character passages: unrelated questions
 * score below 0.15, paraphrases of a passage's fact 0.3 to 0.5, near-restatements above 0.6.
 */
export const DEFAULT_THRESHOLDS = { minCosine: 0.5, minCosineWithWord: 0.3, minCoverage: 0.6 } as const;
/** For a question that explicitly asks about the notes. */
export const EXPLICIT_THRESHOLDS = { minCosine: 0.3, minCosineWithWord: 0.2, minCoverage: 0.3 } as const;

export function searchPassages(
  query: string,
  passages: readonly Passage[],
  queryVector?: Float32Array,
  {
    limit = 3,
    minCosine = DEFAULT_THRESHOLDS.minCosine,
    minCosineWithWord = DEFAULT_THRESHOLDS.minCosineWithWord,
    minCoverage = DEFAULT_THRESHOLDS.minCoverage,
  }: SearchOptions = {},
): Hit[] {
  const q = [...new Set(terms(query))];
  if (!passages.length || (!q.length && !queryVector)) return [];

  // BM25 over the passages.
  const docs = passages.map((p) => terms(`${p.title} ${p.text}`));
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.2;
  const b = 0.75;

  const scored = passages.map((p, i) => {
    const d = docs[i] ?? [];
    const tf = new Map<string, number>();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let bm25 = 0;
    let matched = 0;
    for (const t of q) {
      const f = tf.get(t) ?? 0;
      if (!f) continue;
      matched++;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (passages.length - n + 0.5) / (n + 0.5));
      bm25 += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg));
    }
    const coverage = q.length ? matched / q.length : 0;
    const cosine = queryVector && p.vector ? dot(queryVector, p.vector) : null;
    return { p, bm25, coverage, cosine };
  });

  const relevant = scored.filter(
    (s) =>
      (s.cosine !== null && (s.cosine >= minCosine || (s.bm25 > 0 && s.cosine >= minCosineWithWord))) ||
      (s.bm25 > 0 && s.coverage >= minCoverage),
  );
  if (!relevant.length) return [];

  // Reciprocal rank fusion of the two rankings.
  const rank = (key: (s: (typeof relevant)[number]) => number) => {
    const order = [...relevant].sort((x, y) => key(y) - key(x));
    return new Map(order.map((s, i) => [s, i]));
  };
  const byWords = rank((s) => s.bm25);
  const byMeaning = rank((s) => s.cosine ?? -1);
  const fused = relevant.map((s) => ({
    s,
    // A passage with no query word in it gets no keyword credit, rather than a rank from its order.
    score:
      (s.bm25 > 0 ? 1 / (60 + (byWords.get(s) ?? 0)) : 0) + (s.cosine !== null ? 1 / (60 + (byMeaning.get(s) ?? 0)) : 0),
  }));
  fused.sort((x, y) => y.score - x.score);
  return fused.slice(0, limit).map(({ s, score }) => ({ ...s.p, score }));
}
