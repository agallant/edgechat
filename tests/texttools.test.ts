import { describe, expect, it } from 'vitest';
import { detectRandom, makePassword } from '../src/onebox/random';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';
import {
  answerText,
  base64Decode,
  base64Encode,
  changeCase,
  checkJson,
  codeBlock,
  countText,
  detectText,
  hashText,
  MAX_TEXT,
} from '../src/onebox/texttools';

const run = async (q: string) => {
  const intent = detectText(q);
  if (!intent) throw new Error(`not detected: ${q}`);
  return answerText(intent);
};

describe('detecting text tools', () => {
  it.each([
    ['word count: The quick brown fox.', { kind: 'count', text: 'The quick brown fox.' }],
    ['count the words in "a b c"', { kind: 'count', text: 'a b c' }],
    ['how many characters in: héllo', { kind: 'count', text: 'héllo' }],
    ['uppercase: Hello there', { kind: 'case', to: 'upper', text: 'Hello there' }],
    ['convert to title case the lord of the rings', { kind: 'case', to: 'title', text: 'the lord of the rings' }],
    ['base64 encode Hello, World!', { kind: 'base64', direction: 'encode', text: 'Hello, World!' }],
    ['decode from base64: SGk=', { kind: 'base64', direction: 'decode', text: 'SGk=' }],
    ['url encode a b&c', { kind: 'url', direction: 'encode', text: 'a b&c' }],
    ["what's the sha256 of hello", { kind: 'hash', algorithm: 'SHA-256', text: 'hello' }],
    ['sha-1 hash of `abc`', { kind: 'hash', algorithm: 'SHA-1', text: 'abc' }],
    ['format json {"a":1}', { kind: 'json', text: '{"a":1}' }],
    ['validate json:\n```json\n[1, 2]\n```', { kind: 'json', text: '[1, 2]' }],
  ])('%s', (q, want) => {
    expect(detectText(q)).toEqual(want);
  });

  it('keeps the text exactly as typed, across lines', () => {
    expect(detectText('word count:\n  Line one.\nLine two.  ')).toEqual({ kind: 'count', text: 'Line one.\nLine two.' });
    expect(detectText('base64 encode   Mixed Case  ')).toMatchObject({ text: 'Mixed Case' });
  });

  it('leaves questions about the world to the model', () => {
    expect(detectText('how many words are in War and Peace')).toBeNull();
    expect(detectText('how many characters are in the Lord of the Rings?')).toBeNull();
    expect(detectText('uppercase is a word')).toBeNull();
    expect(detectText('lower my blood pressure')).toBeNull();
    expect(detectText('sha256 vs md5')).toBeNull();
    expect(detectText('check json schema docs')).toBeNull();
    expect(detectText('what is base64')).toBeNull();
    expect(detectText('sha256')).toBeNull();
    expect(detectText('what is the word count of War and Peace')).toBeNull();
    expect(detectText('character count for the Gettysburg Address')).toBeNull();
    expect(detectText('count the words in Moby Dick')).toBeNull();
  });

  it('still counts text set apart after "of" or "in"', () => {
    expect(detectText('word count of: War and Peace')).toEqual({ kind: 'count', text: 'War and Peace' });
    expect(detectText('word count of "War and Peace"')).toEqual({ kind: 'count', text: 'War and Peace' });
  });

  it('unwraps fences with Windows line endings, and caps fenced text too', () => {
    expect(detectText('format json\r\n```json\r\n{"a":1}\r\n```')).toEqual({ kind: 'json', text: '{"a":1}' });
    expect(detectText(`word count:\n\`\`\`\n${'a'.repeat(MAX_TEXT)}\n\`\`\``)).not.toBeNull();
    expect(detectText(`word count:\n\`\`\`\n${'a'.repeat(MAX_TEXT + 1)}\n\`\`\``)).toBeNull();
  });

  it('takes empty text only when it is typed as such', () => {
    expect(detectText('sha256: ""')).toEqual({ kind: 'hash', algorithm: 'SHA-256', text: '' });
    expect(detectText("base64 encode ''")).toEqual({ kind: 'base64', direction: 'encode', text: '' });
    expect(detectText('url encode ``')).toEqual({ kind: 'url', direction: 'encode', text: '' });
    expect(detectText('sha256 of')).toBeNull();
  });

  it('caps the text it takes', () => {
    expect(detectText(`word count: ${'a '.repeat(MAX_TEXT / 2)}`)).not.toBeNull();
    expect(detectText(`word count: ${'a'.repeat(MAX_TEXT + 1)}`)).toBeNull();
  });
});

describe('the tools', () => {
  it('counts', () => {
    expect(countText('The quick brown fox. It’s fast! Isn’t it?\nYes')).toEqual({
      words: 9,
      characters: 45,
      nonSpace: 37,
      lines: 2,
      sentences: 4,
    });
    // An emoji or a combined accent counts as one character.
    expect(countText('👍🏽 café').characters).toBe(6);
    expect(countText('nai\u0308ve cafe\u0301').words).toBe(2);
    expect(countText('\u0308 word').words).toBe(1);
  });

  it('changes case', () => {
    expect(changeCase('the lord of the rings', 'title')).toBe('The Lord Of The Rings');
    expect(changeCase('HELLO. how ARE you? fine', 'sentence')).toBe('Hello. How are you? Fine');
    expect(changeCase('straße', 'upper')).toBe('STRASSE');
  });

  it('round-trips Base64 as UTF-8', () => {
    expect(base64Encode('Hello, World!')).toBe('SGVsbG8sIFdvcmxkIQ==');
    expect(base64Encode('héllo 👋')).toBe('aMOpbGxvIPCfkYs=');
    expect(base64Decode('aMOpbGxvIPCfkYs=')).toBe('héllo 👋');
    expect(base64Decode('aMOpbGxvIPCfkYs')).toBe('héllo 👋');
    expect(base64Decode('PDw_Pz8-Pg')).toBe('<<???>>');
    expect(base64Decode('not base64!')).toBeNull();
    expect(base64Decode('/w==')).toBeNull(); // byte 0xff is not UTF-8 text
    expect(base64Decode('77u/YWJj')).toBe('\uFEFFabc');
    const long = 'x'.repeat(100_000);
    expect(base64Decode(base64Encode(long))).toBe(long);
  });

  it('hashes with Web Crypto', async () => {
    expect(await hashText('abc', 'SHA-256')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await hashText('abc', 'SHA-1')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
  });

  it('checks JSON', () => {
    expect(checkJson('{"a":[1,2]}')).toEqual({ ok: true, pretty: '{\n  "a": [\n    1,\n    2\n  ]\n}' });
    expect(checkJson('{"a":}')).toMatchObject({ ok: false });
    expect(checkJson(' { } ')).toEqual({ ok: true, pretty: '{}' });
  });

  it('formats JSON the way JSON.stringify does, with every token as typed', () => {
    const src = '{"name":"a, b: [c]","esc":"q\\"x","list":[1,{"x":null,"y":[]},true],"n":-1.5e3}';
    expect(checkJson(src)).toEqual({ ok: true, pretty: JSON.stringify(JSON.parse(src), null, 2).replace('-1500', '-1.5e3') });
    expect(checkJson('{"id":9007199254740993}')).toEqual({ ok: true, pretty: '{\n  "id": 9007199254740993\n}' });
  });

  it('declines to format JSON too deep or too big to show', () => {
    expect(checkJson(`${'['.repeat(4000)}0${']'.repeat(4000)}`)).toEqual({ ok: true, pretty: null });
    expect(checkJson(`[${Array(30_000).fill('1').join(',')}]`)).toEqual({ ok: true, pretty: null });
    expect(checkJson(`${'['.repeat(10)}0${']'.repeat(10)}`)).toMatchObject({ ok: true, pretty: expect.any(String) });
  });

  it('fences output so any text stays one copyable block', () => {
    expect(codeBlock('plain')).toBe('```text\nplain\n```');
    expect(codeBlock('has ``` inside')).toBe('````text\nhas ``` inside\n````');
  });

  it('answers', async () => {
    expect((await run('word count: one two three')).card?.headline).toBe('3 words');
    expect((await run('uppercase: abc')).markdown).toBe('Uppercase:\n\n```text\nABC\n```');
    expect((await run('url decode a%20b%26c')).markdown).toContain('a b&c');
    expect((await run('url decode 100%')).markdown).toContain('can’t be URL-decoded');
    expect((await run('base64 decode ***')).markdown).toContain('isn’t Base64');
    expect((await run('sha256 of abc')).markdown).toContain('ba7816bf');
    expect((await run('check json {"a":}')).markdown).toMatch(/^\*\*Not valid JSON\*\*/);
    expect((await run(`format json ${'['.repeat(100)}${']'.repeat(100)}`)).markdown).toContain('too large or too deeply nested');
    expect((await run('sha256: ""')).markdown).toContain('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('generators', () => {
  it('detects passwords and UUIDs', () => {
    expect(detectRandom('generate a password')).toEqual({ kind: 'password', length: 20, symbols: true });
    expect(detectRandom('strong password')).toEqual({ kind: 'password', length: 20, symbols: true });
    expect(detectRandom('give me a 32-character password')).toEqual({ kind: 'password', length: 32, symbols: true });
    expect(detectRandom('random password of 12 characters without symbols')).toEqual({ kind: 'password', length: 12, symbols: false });
    expect(detectRandom('password')).toBeNull();
    expect(detectRandom('generate a 4 character password')).toBeNull();
    expect(detectRandom('how do I reset my password')).toBeNull();
    expect(detectRandom('generate a uuid')).toEqual({ kind: 'uuid', count: 1 });
    expect(detectRandom('generate 5 uuids')).toEqual({ kind: 'uuid', count: 5 });
    expect(detectRandom('what is a uuid')).toBeNull();
  });

  it('makes passwords with every kind of character', () => {
    for (let i = 0; i < 50; i++) {
      const pw = makePassword(12);
      expect(pw).toHaveLength(12);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/[2-9]/);
      expect(pw).toMatch(/[!#$%&*+\-=?@^_~]/);
      expect(pw).not.toMatch(/[lIO01]/);
    }
    expect(makePassword(10, false)).toMatch(/^[A-Za-z2-9]{10}$/);
  });

  it('answers through the router', async () => {
    const r = route('generate 2 uuids', DEFAULT_TOOLS);
    if (r?.tool !== 'random') throw new Error('expected random');
    const a = await runTool(r);
    expect(a.markdown).toMatch(/^2 random UUIDs \(v4\):\n\n```text\n[\da-f-]{36}\n[\da-f-]{36}\n```$/);
  });
});

describe('routing', () => {
  it('sends long pastes to text tools but not to other detectors', () => {
    const long = `word count: ${'lorem ipsum '.repeat(100)}`;
    expect(route(long, DEFAULT_TOOLS)?.tool).toBe('text');
    expect(route(`what is ${'2+'.repeat(200)}2`, DEFAULT_TOOLS)).toBeNull();
    expect(route('sha256 of abc', { ...DEFAULT_TOOLS, offline: false })).toBeNull();
  });
});
