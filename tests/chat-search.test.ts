import { describe, expect, it } from 'vitest';
import { fold, searchChats } from '../src/chat/search';
import type { Conversation } from '../src/chat/store';

const chat = (id: string, title: string, updatedAt: number, ...contents: string[]): Conversation => ({
  id,
  title,
  createdAt: 1,
  updatedAt,
  messages: contents.map((content, i) => ({ id: `${id}-${i}`, role: i % 2 ? 'assistant' : 'user', content, createdAt: i })),
});

const chats = [
  chat('a', 'Trip to Lisbon', 10, 'What should I pack for Lisbon in March?', 'Bring a light jacket: March in Lisbon is mild but rainy.'),
  chat('b', 'Sourdough', 30, 'How long should sourdough proof?', 'Usually 4 to 12 hours, depending on how warm your kitchen is.'),
  chat('c', 'Café notes', 20, 'Ideas for a café menu', 'Pastéis de nata would suit a Lisbon-themed café.'),
];

describe('searchChats', () => {
  it('matches decomposed accents, in messages and queries, and highlights the original text', () => {
    const decomposed = [chat('d', 'Notes', 5, 'Update my re\u0301sume\u0301 tonight')];
    const [hit] = searchChats(decomposed, 'resume');
    expect(hit?.snippet).toEqual({ before: 'Update my ', match: 're\u0301sume\u0301', after: ' tonight' });
    expect(searchChats(decomposed, 're\u0301sume\u0301').length).toBe(1);
    expect(searchChats(chats, 'cafe\u0301').map((h) => h.conversationId)).toEqual(['c']);
  });

  it('finds a word in a message, with a snippet around it', () => {
    const [hit, ...rest] = searchChats(chats, 'jacket');
    expect(rest).toEqual([]);
    expect(hit?.conversationId).toBe('a');
    expect(hit?.messageId).toBe('a-1');
    expect(hit?.snippet).toEqual({ before: 'Bring a light ', match: 'jacket', after: ': March in Lisbon is mild but rainy.' });
  });

  it('needs every word, anywhere in the chat', () => {
    expect(searchChats(chats, 'lisbon rainy').map((h) => h.conversationId)).toEqual(['a']);
    expect(searchChats(chats, 'lisbon nata').map((h) => h.conversationId)).toEqual(['c']);
    expect(searchChats(chats, 'lisbon pizza')).toEqual([]);
  });

  it('ignores case and accents, and keeps the original text in the snippet', () => {
    const [hit] = searchChats(chats, 'PASTEIS');
    expect(hit?.snippet?.match).toBe('Pastéis');
    expect(searchChats(chats, 'cafe').map((h) => h.conversationId)).toEqual(['c']);
  });

  it('puts title matches first, then recent chats', () => {
    expect(searchChats(chats, 'lisbon').map((h) => h.conversationId)).toEqual(['a', 'c']);
    expect(searchChats(chats, 'how').map((h) => h.conversationId)).toEqual(['b']);
  });

  it('shortens long messages at word breaks', () => {
    const long = chat('d', 'Long', 1, `${'word '.repeat(40)}needle ${'more '.repeat(40)}`);
    const s = searchChats([long], 'needle')[0]?.snippet;
    expect(s?.before.startsWith('…word')).toBe(true);
    expect(s?.after.endsWith('more…')).toBe(true);
    expect(s?.before.length).toBeLessThanOrEqual(42);
  });

  it('matches a title alone, without a message', () => {
    expect(searchChats([chat('e', 'Empty chat', 1)], 'empty')).toEqual([{ conversationId: 'e', title: 'Empty chat', updatedAt: 1 }]);
  });

  it('returns nothing for an empty query', () => {
    expect(searchChats(chats, '   ')).toEqual([]);
  });

  it('folds without moving offsets', () => {
    expect(fold('Ça ß')).toHaveLength('Ça ß'.length);
  });
});
