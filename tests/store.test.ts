import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { repoFromUrl, formatBytes } from '../src/llm/cache';
import { toTurns } from '../src/chat/session';
import {
  cleanFolder,
  exportAll,
  getConversation,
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

  it('keep the latest choice of each when copies are merged', () => {
    const pinnedHere = { ...base, pinned: true as const, pinnedAt: 10 };
    const filedThere = { ...base, folder: 'Work', folderAt: 20 };
    // A pin in one tab and a folder in another are separate choices: both stay.
    expect(mergeConversations(pinnedHere, filedThere)).toMatchObject({ pinned: true, pinnedAt: 10, folder: 'Work', folderAt: 20 });
    expect(mergeConversations(filedThere, pinnedHere)).toMatchObject({ pinned: true, pinnedAt: 10, folder: 'Work', folderAt: 20 });
    // An unpin is a choice too: the later copy without a pin wins over an earlier pin.
    const unpinned = mergeConversations({ ...base, pinned: true, pinnedAt: 10 }, { ...base, pinnedAt: 30 });
    expect(unpinned.pinned).toBeUndefined();
    expect(unpinned.pinnedAt).toBe(30);
    // Two choices at the same moment settle the same way in every tab, whichever it merges first.
    const home = { ...base, folder: 'Home', folderAt: 50 };
    const other = { ...base, folder: 'Other', folderAt: 50 };
    expect(mergeConversations(home, other).folder).toBe('Other');
    expect(mergeConversations(other, home).folder).toBe('Other');
    expect(mergeConversations({ ...base, pinnedAt: 50 }, { ...base, pinned: true, pinnedAt: 50 }).pinned).toBe(true);
    expect(mergeConversations({ ...base, pinned: true, pinnedAt: 50 }, { ...base, pinnedAt: 50 }).pinned).toBe(true);
    // An earlier folder doesn't replace a later one.
    expect(mergeConversations({ ...base, folder: 'Home', folderAt: 40 }, filedThere).folder).toBe('Home');
    // A copy that never changed them doesn't undo them.
    expect(mergeConversations({ ...base }, pinnedHere).pinned).toBe(true);
    expect(mergeConversations(pinnedHere, { ...base }).pinned).toBe(true);
  });

  it('come through a backup, cleaned', () => {
    const [c] = parseExport({
      app: 'edgechat',
      conversations: [{ ...base, pinned: true, folder: `  Work\n${'x'.repeat(100)}`, pinnedAt: 7, folderAt: 8 }],
    });
    expect(c?.pinned).toBe(true);
    expect(c?.folder).toBe(`Work ${'x'.repeat(100)}`.slice(0, 60));
    expect(c).toMatchObject({ pinnedAt: 7, folderAt: 8 });
    const [d] = parseExport({ app: 'edgechat', conversations: [{ ...base, pinned: 'yes', folder: 3, pinnedAt: 'x', folderAt: null }] });
    expect(d).toEqual({ ...base });
    // Times of zero or less, or too large to add 1 to, mean nothing.
    const [z] = parseExport({ app: 'edgechat', conversations: [{ ...base, pinnedAt: 0, folderAt: Number.MAX_SAFE_INTEGER + 1 }] });
    expect(z).toEqual({ ...base });
    // Far-future times this app could stamp (1 past a kept one) survive an export and a restore.
    const year3000 = Date.UTC(3000, 0, 1);
    const [far] = parseExport({ app: 'edgechat', conversations: [{ ...base, pinnedAt: year3000 + 1, folderAt: year3000 + 1 }] });
    expect(far).toEqual({ ...base, pinnedAt: year3000 + 1, folderAt: year3000 + 1 });
    // A cleared pin or folder keeps its time, so a restore still outranks an older choice.
    const [e] = parseExport({ app: 'edgechat', conversations: [{ ...base, pinnedAt: 20, folderAt: 21 }] });
    expect(e).toEqual({ ...base, pinnedAt: 20, folderAt: 21 });
  });

  it('go by their own times on import, whichever copy\'s messages are kept', async () => {
    const here = { ...convo('org', 10), pinned: true as const, pinnedAt: 50 };
    await saveConversation(here);
    // Same messages, a later folder choice and an earlier unpin: the folder comes in, the pin stays.
    expect(await importConversations([{ ...convo('org', 10), pinnedAt: 20, folder: 'Work', folderAt: 60 }])).toBe(1);
    expect(await getConversation('org')).toMatchObject({ pinned: true, pinnedAt: 50, folder: 'Work', folderAt: 60 });
    // Newer messages from the backup keep this device's later choices.
    const newer = { ...convo('org', 30), folderAt: 40 };
    expect(await importConversations([newer])).toBe(1);
    expect(await getConversation('org')).toMatchObject({ updatedAt: 30, pinned: true, folder: 'Work', folderAt: 60 });
    // Nothing newer at all: nothing written.
    expect(await importConversations([newer])).toBe(0);
  });

  it('keeps a message saved while an import applies a folder choice', async () => {
    await saveConversation(convo('race', 20));
    const more = { ...convo('race', 21), messages: [...convo('race', 21).messages, { id: 'new', role: 'user' as const, content: 'more', createdAt: 21 }] };
    await Promise.all([importConversations([{ ...convo('race', 10), folder: 'Work', folderAt: 60 }]), saveConversation(more)]);
    expect(await getConversation('race')).toMatchObject({ updatedAt: 21, folder: 'Work' });
    expect((await getConversation('race'))?.messages.map((m) => m.id)).toEqual(['race-m', 'new']);
  });

  it('trims a folder name cut at the length limit, so cleaning it again keeps it', () => {
    const name = cleanFolder(`${'a'.repeat(59)} x`);
    expect(name).toBe('a'.repeat(59));
    expect(cleanFolder(name)).toBe(name);
  });
});
