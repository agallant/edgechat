/**
 * Search across chats, on the device: every word of the query must appear in the chat (its title
 * or any message), ignoring case and accents. Each hit names the first message that matches, with
 * a snippet around it, so the chat can open at that message.
 */
import type { Conversation } from './store';

export interface ChatHit {
  conversationId: string;
  title: string;
  /** The first message containing a query word; none when only the title matched. */
  messageId?: string;
  /** Text around the match, split so the matched word can be highlighted. */
  snippet?: { before: string; match: string; after: string };
  updatedAt: number;
}

/**
 * Lowercase without accents. Combining marks are dropped, so a decomposed "re\u0301sume\u0301"
 * folds like "résumé". `at[i]` is where folded unit i came from in the original, with one entry past
 * the end, so a match can be mapped back for its snippet.
 */
export function foldMap(s: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  let o = 0;
  for (const ch of s) {
    if (!/\p{M}/u.test(ch)) {
      const base = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      // Characters that fold to more or fewer UTF-16 units (rare: "ß", some ligatures) keep their length.
      const f = base.length === ch.length ? base : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
      text += f;
      for (let k = 0; k < f.length; k++) at.push(o + k);
    }
    o += ch.length;
  }
  at.push(s.length);
  return { text, at };
}

export const fold = (s: string) => foldMap(s).text;

export const queryWords = (q: string) => fold(q).split(/\s+/).filter((w) => w.length > 0);

const CONTEXT = 40;

function snippetAt(text: string, at: number, length: number): ChatHit['snippet'] {
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(text.length, at + length + CONTEXT * 2);
  // Start and end at word breaks, so the snippet doesn't open mid-word.
  const space = text.indexOf(' ', start);
  const from = start === 0 ? 0 : space >= 0 && space < at ? space + 1 : start;
  const lastSpace = text.lastIndexOf(' ', end);
  const to = end === text.length ? end : lastSpace > at + length ? lastSpace : end;
  const clean = (s: string) => s.replace(/\s+/g, ' ');
  return {
    before: `${from > 0 ? '…' : ''}${clean(text.slice(from, at))}`,
    match: text.slice(at, at + length),
    after: `${clean(text.slice(at + length, to))}${to < text.length ? '…' : ''}`,
  };
}

export function searchChats(conversations: Conversation[], query: string, limit = 50): ChatHit[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const hits: (ChatHit & { inTitle: boolean })[] = [];
  for (const c of conversations) {
    const title = fold(c.title);
    const folded = c.messages.map((m) => foldMap(m.content));
    const texts = folded.map((f) => f.text);
    // Every word somewhere in the chat, not necessarily in one message.
    if (!words.every((w) => title.includes(w) || texts.some((t) => t.includes(w)))) continue;
    const inTitle = words.every((w) => title.includes(w));
    const hit: ChatHit & { inTitle: boolean } = { conversationId: c.id, title: c.title, updatedAt: c.updatedAt, inTitle };
    // The message holding the most words, earliest first; its first word for the snippet.
    let best = -1;
    let bestCount = 0;
    texts.forEach((t, i) => {
      const n = words.filter((w) => t.includes(w)).length;
      if (n > bestCount) [best, bestCount] = [i, n];
    });
    const m = c.messages[best];
    if (m) {
      const t = texts[best]!;
      const word = words.map((w) => ({ w, at: t.indexOf(w) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at)[0]!;
      hit.messageId = m.id;
      // Back to the original text: the match runs up to the next kept character, so trailing marks stay in it.
      const map = folded[best]!.at;
      const from = map[word.at]!;
      hit.snippet = snippetAt(m.content, from, map[word.at + word.w.length]! - from);
    }
    hits.push(hit);
  }
  // Titles that match come first; then the most recently used chats.
  hits.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.updatedAt - a.updatedAt);
  return hits.slice(0, limit).map(({ inTitle: _, ...h }) => h);
}
