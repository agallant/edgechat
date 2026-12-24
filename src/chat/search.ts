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

/** Lowercase without accents, keeping one character per character so offsets still line up. */
export function fold(s: string): string {
  let out = '';
  for (const ch of s) {
    const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    // Characters that fold to more or fewer UTF-16 units (rare: "ß", some ligatures) keep their length.
    out += base.length === ch.length ? base : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
  }
  return out;
}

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
    const texts = c.messages.map((m) => fold(m.content));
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
      hit.snippet = snippetAt(m.content, word.at, word.w.length);
    }
    hits.push(hit);
  }
  // Titles that match come first; then the most recently used chats.
  hits.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.updatedAt - a.updatedAt);
  return hits.slice(0, limit).map(({ inTitle: _, ...h }) => h);
}
