import type { ChatTurn } from '../llm/protocol';
import type { RetrievedContext } from './types';

/**
 * Put retrieved passages in front of the latest question. Small models follow instructions in
 * the user turn far better than in the system prompt, so the context goes there; the stored
 * chat keeps the question as the user typed it.
 */
export function withContext(turns: ChatTurn[], ctx: RetrievedContext[]): ChatTurn[] {
  const passages = ctx.flatMap((c) => c.passages);
  const last = turns.at(-1);
  if (!passages.length || last?.role !== 'user') return turns;
  const sources = passages.map((p, i) => `[${i + 1}] ${p.title}\n${p.text}`).join('\n\n');
  const content =
    'Use the sources below to answer the question. Cite them like [1]. ' +
    "If they don't contain the answer, say so and answer briefly from what you know.\n\n" +
    `${sources}\n\nQuestion: ${last.content}`;
  return [...turns.slice(0, -1), { role: 'user', content }];
}

/** A short answer straight from the first passage, for when no model is loaded. */
export function excerptAnswer(ctx: RetrievedContext): string | null {
  const p = ctx.passages[0];
  if (!p) return null;
  const sentences = p.text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [p.text];
  return `**${p.title}**: ${sentences.slice(0, 3).join('').trim()}`;
}
