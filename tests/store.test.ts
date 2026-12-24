import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { repoFromUrl, formatBytes } from '../src/llm/cache';
import { toTurns } from '../src/chat/session';
import {
  exportAll,
  importConversations,
  mergeConversations,
  listConversations,
  parseExport,
  saveConversation,
  titleFrom,
  type Conversation,
} from '../src/chat/store';
import { DEFAULTS, parseSettings } from '../src/settings';

const convo = (id: string, updatedAt: number): Conversation => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt,
  messages: [{ id: `${id}-m`, role: 'user', content: 'hi', createdAt: 1 }],
});

describe('conversation store', () => {
  it('lists newest first and round-trips through export/import', async () => {
    await saveConversation(convo('a', 10));
    await saveConversation(convo('b', 20));
    expect((await listConversations()).map((c) => c.id)).toEqual(['b', 'a']);

    const file = JSON.parse(JSON.stringify(await exportAll()));
    expect(parseExport(file)).toHaveLength(2);
    // Same data again: nothing newer, nothing added.
    expect(await importConversations(parseExport(file))).toBe(0);
    expect(await importConversations([convo('a', 30), convo('c', 5)])).toBe(2);
    expect((await listConversations()).map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('rejects files that are not EdgeChat exports and skips malformed entries', () => {
    expect(() => parseExport({ hello: 1 })).toThrow();
    expect(parseExport({ app: 'edgechat', conversations: [convo('ok', 1), { id: 3 }] })).toHaveLength(1);
  });

  it('drops malformed message metadata on import', () => {
    const c = convo('m', 1);
    const bad = {
      ...c,
      messages: [
        {
          ...c.messages[0],
          role: 'assistant',
          meta: {
            tool: 'wikipedia',
            model: 'x',
            sources: [{ title: 'ok', url: 'https://en.wikipedia.org/wiki/X' }, { title: 'evil', url: 'javascript:alert(1)' }, 'x'],
            card: { label: 'L', headline: 'H', rows: 'x' },
          },
        },
        { ...c.messages[0], id: 'm2', meta: { sources: 'x', card: { rows: [] } } },
        { ...c.messages[0], id: 'm3' },
      ],
    };
    const [out] = parseExport({ app: 'edgechat', conversations: [bad] });
    expect(out?.messages[0]?.meta).toEqual({
      tool: 'wikipedia',
      model: 'x',
      sources: [{ title: 'ok', url: 'https://en.wikipedia.org/wiki/X' }],
      card: { label: 'L', headline: 'H' },
    });
    expect(out?.messages[1]?.meta).toBeUndefined();
    const weather = { ...c.messages[0], id: 'm5', role: 'assistant', meta: { tool: 'weather', card: { label: 'W', headline: '5°', note: 'Not this one?' } } };
    const [noted] = parseExport({ app: 'edgechat', conversations: [{ ...c, messages: [weather] }] });
    expect(noted?.messages[0]?.meta?.card?.note).toBe('Not this one?');
    const fromNotes = { ...c.messages[0], id: 'm4', role: 'assistant', meta: { tool: 'notes', sources: [{ title: 'Trip', url: '#notes' }] } };
    const [kept] = parseExport({ app: 'edgechat', conversations: [{ ...c, messages: [fromNotes] }] });
    expect(kept?.messages[0]?.meta).toEqual(fromNotes.meta);
    const offline = { ...c.messages[0], id: 'm6', role: 'assistant', meta: { tool: 'knowledge', sources: [{ title: 'Water — Chemistry', url: '#knowledge/c1/Water%20(molecule)' }] } };
    const [article] = parseExport({ app: 'edgechat', conversations: [{ ...c, messages: [offline] }] });
    expect(article?.messages[0]?.meta).toEqual(offline.meta);
    // Only well-formed article links: a bad escape or another in-app hash is still dropped.
    const odd = { ...offline, meta: { tool: 'knowledge', sources: [{ title: 'x', url: '#knowledge/c1/%E0%A4%A' }, { title: 'y', url: '#settings' }] } };
    expect(parseExport({ app: 'edgechat', conversations: [{ ...c, messages: [odd] }] })[0]?.messages[0]?.meta?.sources).toBeUndefined();
    expect(out?.messages[2]).toEqual(c.messages[0] && { ...c.messages[0], id: 'm3' });
  });

  it('makes short titles', () => {
    expect(titleFrom('  Hello there\nsecond line')).toBe('Hello there');
    expect(titleFrom('')).toBe('New chat');
    const t = titleFrom('Please write a detailed comparison of every sorting algorithm you know');
    expect(t.length).toBeLessThanOrEqual(49);
    expect(t.endsWith('…')).toBe(true);
  });
});

describe('toTurns', () => {
  it('adds the system prompt and skips failed or empty replies', () => {
    const turns = toTurns('Be nice', [
      { id: '1', role: 'user', content: 'q1', createdAt: 1 },
      { id: '2', role: 'assistant', content: '', createdAt: 2, meta: { error: 'boom' } },
      { id: '3', role: 'user', content: 'q2', createdAt: 3 },
    ]);
    expect(turns).toEqual([
      { role: 'system', content: 'Be nice' },
      { role: 'user', content: 'q1' },
      { role: 'user', content: 'q2' },
    ]);
    expect(toTurns('  ', [])).toEqual([]);
  });
});

describe('settings', () => {
  it('falls back to defaults and clamps bad values', () => {
    expect(parseSettings(null)).toEqual(DEFAULTS);
    expect(parseSettings('not json')).toEqual(DEFAULTS);
    const s = parseSettings(JSON.stringify({ temperature: 9, maxNewTokens: 'x', theme: 'neon', lastModelId: 'm' }));
    expect(s.temperature).toBe(1.5);
    expect(s.maxNewTokens).toBe(DEFAULTS.maxNewTokens);
    expect(s.theme).toBe('system');
    expect(s.lastModelId).toBe('m');
  });
});

describe('model cache helpers', () => {
  it('maps cached Hub URLs to repo ids', () => {
    expect(repoFromUrl('https://huggingface.co/onnx-community/Qwen3-0.6B-ONNX/resolve/main/onnx/model_q4f16.onnx')).toBe(
      'onnx-community/Qwen3-0.6B-ONNX',
    );
    expect(repoFromUrl('http://localhost/edgechat/ort/ort-wasm-simd-threaded.wasm')).toBeNull();
  });

  it('formats sizes', () => {
    expect(formatBytes(1_500_000_000)).toBe('1.5 GB');
    expect(formatBytes(136_000_000)).toBe('136 MB');
    expect(formatBytes(900)).toBe('900 B');
  });
});

describe('pins and folders', () => {
  const base = { id: 'p', title: 'T', createdAt: 1, updatedAt: 5, messages: [] };

  it('keep the latest choice when copies are merged', () => {
    const pinnedHere = { ...base, pinned: true as const, organizedAt: 10 };
    const filedThere = { ...base, folder: 'Work', organizedAt: 20 };
    expect(mergeConversations(pinnedHere, filedThere)).toMatchObject({ folder: 'Work', organizedAt: 20 });
    expect(mergeConversations(pinnedHere, filedThere).pinned).toBeUndefined();
    expect(mergeConversations(filedThere, pinnedHere)).toMatchObject({ folder: 'Work', organizedAt: 20 });
    // An unpin is a choice too: the later copy without a pin wins over an earlier pin.
    expect(mergeConversations({ ...base, pinned: true, organizedAt: 10 }, { ...base, organizedAt: 30 }).pinned).toBeUndefined();
    // A copy that never changed them doesn't undo them.
    expect(mergeConversations({ ...base }, pinnedHere).pinned).toBe(true);
    expect(mergeConversations(pinnedHere, { ...base }).pinned).toBe(true);
  });

  it('come through a backup, cleaned', () => {
    const [c] = parseExport({
      app: 'edgechat',
      conversations: [{ ...base, pinned: true, folder: `  Work\n${'x'.repeat(100)}`, organizedAt: 7 }],
    });
    expect(c?.pinned).toBe(true);
    expect(c?.folder).toBe(`Work ${'x'.repeat(100)}`.slice(0, 60));
    expect(c?.organizedAt).toBe(7);
    const [d] = parseExport({ app: 'edgechat', conversations: [{ ...base, pinned: 'yes', folder: 3, organizedAt: 'x' }] });
    expect(d).toEqual({ ...base });
  });
});
