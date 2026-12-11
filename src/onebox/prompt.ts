import type { ChatTurn } from '../llm/protocol';
import { terms } from '../notes/search';
import type { RetrievedContext } from './types';

/**
 * Put retrieved passages in front of the latest question. Small models follow instructions in
 * the user turn far better than in the system prompt, so the context goes there; the stored
 * chat keeps the question as the user typed it.
 */
export function withContext(turns: ChatTurn[], ctx: RetrievedContext[], maxChars = Infinity): ChatTurn[] {
  const passages = fitPassages(ctx.flatMap((c) => c.passages), maxChars);
  const last = turns.at(-1);
  if (!passages.length || last?.role !== 'user') return turns;
  const sources = passages.map((p, i) => `[${i + 1}] ${p.title}\n${p.text}`).join('\n\n');
  const content =
    'Use the sources below to answer the question. Cite them like [1], and copy names, numbers ' +
    'and codes exactly as written. ' +
    "If they don't contain the answer, say so and answer briefly from what you know.\n\n" +
    `${sources}\n\nQuestion: ${last.content}`;
  return [...turns.slice(0, -1), { role: 'user', content }];
}

/**
 * Shorten passages to `maxChars` in all, so a long source can't push the prompt past what the
 * device can hold. Each passage keeps an equal share (a short one passes its spare room on) and
 * is cut at a sentence end where one is near. Passages stay in order and none is dropped, so the
 * numbers the model cites still match the sources listed under the answer.
 */
export function fitPassages<P extends { text: string }>(passages: P[], maxChars: number): P[] {
  let left = maxChars;
  const order = passages.map((p, i) => ({ i, len: p.text.length })).sort((a, b) => a.len - b.len);
  const out = [...passages];
  order.forEach(({ i, len }, k) => {
    const share = Math.floor(left / (order.length - k));
    const p = passages[i]!;
    if (len > share) out[i] = { ...p, text: cut(p.text, share) };
    left -= Math.min(len, share);
  });
  return out;
}

function cut(text: string, max: number): string {
  if (max <= 0) return '…';
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'));
  return end > max * 0.5 ? head.slice(0, end + 1) : `${head.trimEnd()}…`;
}

/**
 * A short answer straight from the first passage, for when no model is loaded. Its opening
 * sentences by default (right for encyclopedia intros); with `focus`, the sentences that share
 * the most words with the question (right for notes, where the answer can be anywhere).
 */
export function excerptAnswer(ctx: RetrievedContext, focus = false): string | null {
  const e = excerpt(ctx, focus);
  return e && `**${e.title}**: ${e.text}`;
}

export function excerpt(ctx: RetrievedContext, focus = false): { title: string; text: string } | null {
  const p = ctx.passages[0];
  if (!p) return null;
  // A period between digits ("3.5") is part of a number, not a sentence end.
  const sentences = p.text.match(/(?:\d\.(?=\d)|[^.!?])+(?:[.!?]+|$)\s*/g) ?? [p.text];
  let picked = sentences.slice(0, 3);
  if (focus) {
    const q = new Set(terms(ctx.query));
    const scored = sentences.map((text, i) => ({ text, i, score: terms(text).filter((t) => q.has(t)).length }));
    const best = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 2);
    if (best.length) picked = best.sort((a, b) => a.i - b.i).map((x) => x.text);
  }
  return { title: p.title, text: picked.join(' ').replace(/\s+/g, ' ').trim() };
}
