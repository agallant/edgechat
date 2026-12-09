import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { chunkText } from '../src/notes/chunk';
import { detectNotesQuery } from '../src/notes/intent';
import { excerptAnswer } from '../src/onebox/prompt';
import { EXPLICIT_THRESHOLDS, searchPassages, terms, type Passage } from '../src/notes/search';
import { listNotes, parseNotes, saveNote, toExport, type Note } from '../src/notes/store';

describe('chunkText', () => {
  it('keeps short notes whole', () => {
    expect(chunkText('Buy milk. Call Sam.')).toEqual(['Buy milk. Call Sam.']);
  });

  it('splits long text on sentence boundaries within the size', () => {
    const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const chunks = chunkText(text, 200);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(200);
      expect(c).toMatch(/\.$/);
    }
  });

  it('overlaps one short sentence between passages', () => {
    const text = Array.from({ length: 12 }, (_, i) => `Fact ${i} matters.`).join(' ');
    const [a, b] = chunkText(text, 80);
    const lastOfA = a?.split('. ').at(-1);
    expect(b?.startsWith(lastOfA ?? '???')).toBe(true);
  });

  it('hard-splits a sentence longer than the size', () => {
    const chunks = chunkText('word '.repeat(300), 100);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(100);
    expect(chunks.join(' ').split(' ').length).toBeGreaterThanOrEqual(300);
  });

  it('keeps decimal numbers whole and still splits at real sentence ends', () => {
    expect(chunkText('Budget is 3.5 million.')).toEqual(['Budget is 3.5 million.']);
    expect(chunkText('The rate is 3.5 percent. Version 1.2.3 ships.')).toEqual(['The rate is 3.5 percent. Version 1.2.3 ships.']);
    expect(chunkText('Done. Next item.', 12)).toEqual(['Done.', 'Next item.']);
  });

  it('only carries a sentence over when it fits beside the next one', () => {
    const short = `${'a'.repeat(99)}.`;
    const long = `${'b '.repeat(199)}b.`;
    const chunks = chunkText(`Start here. ${short} ${long}`, 400);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(400);
    expect(chunks.at(-1)).toBe(long);
  });

  it('treats paragraphs as boundaries and ignores blank text', () => {
    expect(chunkText('First para\n\nSecond para', 1000)).toEqual(['First para Second para']);
    expect(chunkText('  \n\n ')).toEqual([]);
  });
});

describe('terms', () => {
  it('drops stopwords and folds plurals and accents', () => {
    expect(terms('What are the Cafés opening hours?')).toEqual(['cafe', 'open', 'hour']);
    expect(terms('Room 4 on floor 2')).toEqual(['room', '4', 'floor', '2']);
  });
});

const v = (...xs: number[]) => {
  const len = Math.hypot(...xs);
  return Float32Array.from(xs.map((x) => x / len));
};

const passages: Passage[] = [
  { noteId: 'a', title: 'Wifi', text: 'The guest wifi password is tangerine-42.', vector: v(1, 0, 0, 0) },
  { noteId: 'b', title: 'Standup', text: 'Maya owns the billing migration; due Friday.', vector: v(0, 1, 0, 0) },
  { noteId: 'c', title: 'Recipes', text: 'Pancakes: flour, eggs, milk, a pinch of salt.', vector: v(0, 0, 1, 0) },
];

it('matches accented and plain spellings', () => {
  expect(terms('Málaga')).toEqual(terms('Malaga'));
  expect(terms('Zoë café')).toEqual(['zoe', 'cafe']);
});

describe('searchPassages', () => {
  it('finds passages by keyword without vectors', () => {
    const plain = passages.map(({ vector: _, ...p }) => p);
    const hits = searchPassages('guest wifi password', plain);
    expect(hits.map((h) => h.noteId)).toEqual(['a']);
  });

  it('finds passages by meaning when words differ', () => {
    const hits = searchPassages('who is doing the payments work?', passages, v(0.1, 1, 0, 0));
    expect(hits[0]?.noteId).toBe('b');
  });

  it('ranks by meaning alone when no passage shares a word with the question', () => {
    const unit = (c: number) => {
      const x = new Float32Array(2);
      x[0] = c;
      x[1] = Math.sqrt(1 - c * c);
      return x;
    };
    const ps = ['a', 'b', 'c', 'd'].map((id, i) => ({ noteId: id, title: id, text: `zzz${id}`, vector: unit([0.8, 0.51, 0.6, 0.99][i] ?? 0) }));
    const hits = searchPassages('qqq', ps, unit(1));
    expect(hits.map((h) => h.noteId)).toEqual(['d', 'a', 'c']);
  });

  it('returns nothing for unrelated questions', () => {
    expect(searchPassages('write a poem about the sea', passages, v(0.2, 0.2, 0.2, 1))).toEqual([]);
    expect(searchPassages('', [])).toEqual([]);
  });

  it('lets an explicit request lower the bar', () => {
    const q = 'billing status update';
    expect(searchPassages(q, passages.map(({ vector: _, ...p }) => p))).toEqual([]);
    const plain = passages.map(({ vector: _, ...p }) => p);
    expect(searchPassages(q, plain, undefined, EXPLICIT_THRESHOLDS)[0]?.noteId).toBe('b');
  });

  it('accepts a moderate meaning match when a keyword is shared too', () => {
    // cos ≈ 0.37 with passage b, and "billing" appears in it.
    const q = v(0, 0.4, 0, 1);
    expect(searchPassages('billing owner?', passages, q)[0]?.noteId).toBe('b');
    expect(searchPassages('who is responsible?', passages, q)).toEqual([]);
  });

  it('ranks a passage that matches on both signals first', () => {
    const hits = searchPassages('pancakes recipe milk', passages, v(0.2, 0.2, 1, 0), { minCosine: 0.1 });
    expect(hits[0]?.noteId).toBe('c');
  });
});

describe('detectNotesQuery', () => {
  it('spots explicit requests and strips the phrasing', () => {
    expect(detectNotesQuery('What do my notes say about the wifi password?')).toBe('about the wifi password?');
    expect(detectNotesQuery('notes: wifi password')).toBe('wifi password');
    expect(detectNotesQuery('Search my notes for Maya')).toBe('for Maya');
  });

  it('ignores ordinary questions', () => {
    expect(detectNotesQuery('How do I take good notes?')).toBeNull();
    expect(detectNotesQuery('What is the capital of France?')).toBeNull();
  });
});

describe('notes store', () => {
  const note: Note = {
    id: 'n1',
    title: 'Wifi',
    text: 'The guest wifi password is tangerine-42.',
    createdAt: 1,
    updatedAt: 2,
    chunks: [{ text: 'The guest wifi password is tangerine-42.', vector: v(1, 0) }],
    embedModel: 'm',
  };

  it('round-trips notes with their vectors', async () => {
    await saveNote(note);
    const [back] = await listNotes();
    expect(back?.title).toBe('Wifi');
    expect(back?.chunks[0]?.vector?.length).toBe(2);
  });

  it('exports text only and validates imports', () => {
    const [out] = toExport([note]);
    expect(out).toEqual({ id: 'n1', title: 'Wifi', text: note.text, createdAt: 1, updatedAt: 2 });
    expect(parseNotes([out, { id: 3 }, null])).toHaveLength(1);
    expect(parseNotes(undefined)).toEqual([]);
  });
});

describe('excerpts from notes', () => {
  it('quotes a decimal number whole', () => {
    const ctx = { tool: 'notes' as const, query: 'what is the budget', passages: [{ title: 'Plan', text: 'Budget is 3.5 million. Launch is in May.', url: '#notes' }] };
    expect(excerptAnswer(ctx, true)).toBe('**Plan**: Budget is 3.5 million.');
  });

  it('quotes the sentences that answer the question', () => {
    const text =
      'Maya owns the billing migration and expects it done by Friday. Leo is fixing the flaky login test. ' +
      'We agreed to move the retro to Thursday at 3pm.';
    const ctx = { tool: 'notes' as const, query: 'When is the retro?', passages: [{ title: 'Standup', text, url: '#notes' }] };
    expect(excerptAnswer(ctx, true)).toBe('**Standup**: We agreed to move the retro to Thursday at 3pm.');
    expect(excerptAnswer(ctx)).toContain('Maya owns');
  });
});
