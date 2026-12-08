import { describe, expect, it } from 'vitest';
import { fitToBudget } from '../src/chat/context';
import type { ChatTurn } from '../src/llm/protocol';

// One "token" per character keeps the arithmetic obvious.
const count = (ms: ChatTurn[]) => ms.reduce((n, m) => n + m.content.length, 0);

const convo: ChatTurn[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'aaaa' },
  { role: 'assistant', content: 'bbbb' },
  { role: 'user', content: 'cccc' },
  { role: 'assistant', content: 'dddd' },
  { role: 'user', content: 'eeee' },
];

describe('fitToBudget', () => {
  it('keeps everything that fits', () => {
    expect(fitToBudget(convo, 100, count)).toEqual({ messages: convo, dropped: 0 });
  });

  it('drops the oldest question-and-answer pairs first', () => {
    const { messages, dropped } = fitToBudget(convo, 15, count);
    expect(dropped).toBe(2);
    expect(messages.map((m) => m.content)).toEqual(['sys', 'cccc', 'dddd', 'eeee']);
  });

  it('always keeps the system prompt and the latest message', () => {
    const { messages } = fitToBudget(convo, 1, count);
    expect(messages.map((m) => m.content)).toEqual(['sys', 'eeee']);
  });

  it('works without a system prompt', () => {
    const { messages } = fitToBudget(convo.slice(1), 8, count);
    expect(messages.map((m) => m.content)).toEqual(['eeee']);
  });
});
