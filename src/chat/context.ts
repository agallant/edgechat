import type { ChatTurn } from '../llm/protocol';

/**
 * Drop the oldest turns until the prompt fits `budget` tokens. The system prompt and the latest
 * user turn are always kept; turns go in user/assistant pairs so the model never sees an answer
 * without its question.
 */
export function fitToBudget(
  messages: ChatTurn[],
  budget: number,
  countTokens: (messages: ChatTurn[]) => number,
): { messages: ChatTurn[]; dropped: number } {
  const system = messages[0]?.role === 'system' ? [messages[0]] : [];
  let rest = messages.slice(system.length);
  let dropped = 0;
  while (rest.length > 1 && countTokens([...system, ...rest]) > budget) {
    const n = rest[0]?.role === 'user' && rest[1]?.role === 'assistant' && rest.length > 2 ? 2 : 1;
    rest = rest.slice(n);
    dropped += n;
  }
  return { messages: [...system, ...rest], dropped };
}
