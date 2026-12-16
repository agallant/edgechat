/**
 * Text tools that run on the device: word and character counts, case changes, Base64 and URL
 * encoding, SHA hashes (Web Crypto) and JSON checking. Each starts with a command naming the
 * tool ("base64 encode …", "sha256 of …", "word count: …"), and the rest of the message,
 * exactly as typed, is the text it works on.
 */
import type { ToolAnswer } from './types';

export type TextCase = 'upper' | 'lower' | 'title' | 'sentence';
export type Hash = 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512';

export type TextIntent =
  | { kind: 'count'; text: string }
  | { kind: 'case'; to: TextCase; text: string }
  | { kind: 'base64' | 'url'; direction: 'encode' | 'decode'; text: string }
  | { kind: 'hash'; algorithm: Hash; text: string }
  | { kind: 'json'; text: string };

/** Longest text the tools take: a long paste, but nothing that would stall the page. */
export const MAX_TEXT = 20_000;

const SEP = String.raw`(?<sep>\s*:\s*|\s+)`;
const POLITE = String.raw`^(?:(?:please|can you|could you|what(?:'s| is)(?: the)?|give me(?: the)?|show(?: me)?(?: the)?)\s+)*`;

/** Detect a text-tool command. The payload keeps its case and whitespace. */
export function detectText(message: string): TextIntent | null {
  const raw = message.trim();
  if (!raw || raw.length > MAX_TEXT + 100) return null;
  const s = raw.replace(new RegExp(POLITE, 'i'), '');
  for (const [re, make, strict] of PATTERNS) {
    const m = re.exec(s);
    if (!m) continue;
    const payload = m.groups?.text ?? '';
    // Questions that could be about the world ("how many words are in War and Peace") only count
    // with the text set apart: after a colon, or in quotes or a code block.
    if (strict && !/^\s*:/.test(m.groups?.sep ?? '') && !isWrapped(payload) && !strict.test(payload)) continue;
    const text = unwrap(payload);
    // Empty text only counts when it was typed as such: `sha256: ""` is the hash of nothing.
    if (text === null || (!text && !isWrapped(payload))) return null;
    return make(m, text);
  }
  return null;
}

type Make = (m: RegExpExecArray, text: string) => TextIntent | null;

const HASHES: Record<string, Hash> = { 'sha-1': 'SHA-1', sha1: 'SHA-1', 'sha-256': 'SHA-256', sha256: 'SHA-256', sha2: 'SHA-256', 'sha-384': 'SHA-384', sha384: 'SHA-384', 'sha-512': 'SHA-512', sha512: 'SHA-512' };
const CASES: Record<string, TextCase> = { upper: 'upper', uppercase: 'upper', caps: 'upper', 'all caps': 'upper', lower: 'lower', lowercase: 'lower', title: 'title', 'title case': 'title', sentence: 'sentence', 'sentence case': 'sentence' };

const CASE_WORD = String.raw`(?<to>upper|uppercase|lower|lowercase|title case|sentence case|all caps)(?: case)?`;
const ALG = String.raw`(?<alg>sha-?(?:1|256|384|512|2))(?: hash| digest| sum)?`;
const makeHash: Make = (m, text) => {
  const algorithm = HASHES[(m.groups?.alg ?? '').toLowerCase()];
  return algorithm ? { kind: 'hash', algorithm, text } : null;
};

const makeCase: Make = (m, text) => {
  const to = CASES[(m.groups?.to ?? '').toLowerCase()];
  return to ? { kind: 'case', to, text } : null;
};

/** Text that is plainly data, not a sentence, so it needs no colon or quotes. */
const NEVER = /(?!)/;
const JSONISH = /^\s*[[{]/;

/**
 * Each pattern, what it makes, and when the text must be set apart (see detectText): false for
 * never, else a pattern that lets the text through anyway.
 */
const PATTERNS: [RegExp, Make, RegExp | false][] = [
  [
    new RegExp(String.raw`^(?:(?:word|character|char|letter) count|count(?: the)? (?:words|characters|chars|letters))(?!\s+(?:of|for|in)\b)${SEP}(?<text>[\s\S]+)$`, 'i'),
    (_m, text) => ({ kind: 'count', text }),
    false,
  ],
  // "the word count of War and Peace" asks about a book, so the text must be set apart.
  [
    new RegExp(String.raw`^(?:(?:word|character|char|letter) count (?:of|for)|count(?: the)? (?:words|characters|chars|letters) (?:in|of))${SEP}(?<text>[\s\S]+)$`, 'i'),
    (_m, text) => ({ kind: 'count', text }),
    NEVER,
  ],
  [
    new RegExp(String.raw`^how many (?:words|characters|chars|letters) (?:are )?in(?: this)?${SEP}(?<text>[\s\S]+)$`, 'i'),
    (_m, text) => ({ kind: 'count', text }),
    NEVER,
  ],
  [
    new RegExp(String.raw`^(?:convert|change|make|turn)(?: this| it| the text)? (?:to|into) ${CASE_WORD}${SEP}(?<text>[\s\S]+)$`, 'i'),
    makeCase,
    false,
  ],
  [new RegExp(String.raw`^${CASE_WORD}${SEP}(?<text>[\s\S]+)$`, 'i'), makeCase, NEVER],
  [
    new RegExp(String.raw`^(?:base ?64 (?<dir>encode|decode)|(?<dir2>encode|decode) (?:(?:in|to|from|as) )?base ?64)${SEP}(?<text>[\s\S]+)$`, 'i'),
    (m, text) => ({ kind: 'base64', direction: dir(m), text }),
    false,
  ],
  [
    new RegExp(String.raw`^(?:url ?(?<dir>encode|decode)|(?<dir2>encode|decode) (?:(?:for|as|from) )?(?:a )?url|percent[- ]?(?<dir3>encode|decode))${SEP}(?<text>[\s\S]+)$`, 'i'),
    (m, text) => ({ kind: 'url', direction: dir(m), text }),
    false,
  ],
  // "sha256 of hello" is a command; "sha256 vs md5" is a question, unless the text is quoted.
  [new RegExp(String.raw`^(?:hash(?: of)? )?${ALG}(?: of| for)${SEP}(?<text>[\s\S]+)$`, 'i'), makeHash, false],
  [new RegExp(String.raw`^(?:hash(?: of)? )?${ALG}${SEP}(?<text>[\s\S]+)$`, 'i'), makeHash, NEVER],
  [
    new RegExp(String.raw`^(?:(?:format|pretty[- ]?print|prettify|validate|check|beautify)(?: this| the| my)? json|is this valid json|json (?:format|validate|check|pretty[- ]?print))${SEP}(?<text>[\s\S]+)$`, 'i'),
    (_m, text) => ({ kind: 'json', text }),
    JSONISH,
  ],
];

function dir(m: RegExpExecArray): 'encode' | 'decode' {
  const g = m.groups ?? {};
  return (g.dir ?? g.dir2 ?? g.dir3 ?? '').toLowerCase() === 'decode' ? 'decode' : 'encode';
}

const QUOTES: [string, string][] = [['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['`', '`']];

function isWrapped(text: string): boolean {
  const t = text.trim();
  return /^```[\s\S]*```$/.test(t) || QUOTES.some(([a, b]) => t.length >= 2 && t.startsWith(a) && t.endsWith(b));
}

/** Strip one layer of quotes, backticks or a code fence around the payload; null if too long. */
function unwrap(text: string): string | null {
  let t = text.trim();
  const fence = /^```[\w-]*\r?\n([\s\S]*?)(?:\r?\n)?```$/.exec(t);
  if (fence) t = fence[1] ?? '';
  else for (const [a, b] of QUOTES) {
    if (t.length >= 2 && t.startsWith(a) && t.endsWith(b)) {
      t = t.slice(a.length, -b.length);
      break;
    }
  }
  return t.length > MAX_TEXT ? null : t;
}

// ---- The tools ----

export interface Counts {
  words: number;
  characters: number;
  nonSpace: number;
  lines: number;
  sentences: number;
}

export function countText(text: string): Counts {
  const graphemes = [...segmentGraphemes(text)];
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’-][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu)?.length ?? 0;
  const sentences = text.split(/[.!?…]+(?:\s|$)/u).filter((p) => /[\p{L}\p{N}]/u.test(p)).length;
  return {
    words,
    characters: graphemes.length,
    nonSpace: graphemes.filter((g) => !/^\s+$/u.test(g)).length,
    lines: text.split(/\r\n|\r|\n/).length,
    sentences,
  };
}

/** User-perceived characters, so an emoji or an accented letter counts once. */
function segmentGraphemes(text: string): Iterable<string> {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

export function changeCase(text: string, to: TextCase): string {
  switch (to) {
    case 'upper':
      return text.toUpperCase();
    case 'lower':
      return text.toLowerCase();
    case 'title':
      return text.toLowerCase().replace(/(^|[\s\-–—/(“"'‘])(\p{L})/gu, (_m, pre: string, c: string) => pre + c.toUpperCase());
    case 'sentence':
      return text.toLowerCase().replace(/(^\s*|[.!?…]\s+)(\p{L})/gu, (_m, pre: string, c: string) => pre + c.toUpperCase());
  }
}

/** Base64 of the text's UTF-8 bytes. */
export function base64Encode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Text from Base64 (standard or URL-safe, padding optional); null if it isn't valid UTF-8 text. */
export function base64Decode(input: string): string | null {
  let b = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b)) return null;
  b = b.replace(/=+$/, '');
  if (b.length % 4 === 1) return null;
  b += '='.repeat((4 - (b.length % 4)) % 4);
  let bin: string;
  try {
    bin = atob(b);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function urlDecode(text: string): string | null {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

export async function hashText(text: string, algorithm: Hash): Promise<string> {
  const digest = await crypto.subtle.digest(algorithm, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** pretty is null when the JSON is valid but too big or too deeply nested to show formatted. */
export type JsonResult = { ok: true; pretty: string | null } | { ok: false; error: string };

/** Most characters of formatted JSON to show, and deepest nesting to indent. */
export const MAX_PRETTY = 100_000;
const MAX_DEPTH = 64;

export function checkJson(text: string): JsonResult {
  try {
    JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg.replace(/^JSON\.parse: /, '') };
  }
  return { ok: true, pretty: prettyJson(text) };
}

const JSON_SPACE = new Set([' ', '\t', '\n', '\r']);
const TOKEN_END = /[\s,:\]}]/;

/**
 * Re-indent JSON that already parsed, copying every token as typed: numbers keep all their digits
 * (JSON.parse would round 9007199254740993) and string escapes stay as they were. Stops as soon as
 * the output passes MAX_PRETTY or the nesting passes MAX_DEPTH, so the work stays small.
 */
function prettyJson(text: string): string | null {
  let out = '';
  let depth = 0;
  let i = 0;
  const n = text.length;
  const newline = () => '\n' + '  '.repeat(depth);
  while (i < n) {
    const c = text[i]!;
    if (JSON_SPACE.has(c)) {
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      let j = i + 1;
      while (j < n && JSON_SPACE.has(text[j]!)) j++;
      if (text[j] === close) {
        out += c + close;
        i = j + 1;
      } else {
        if (++depth > MAX_DEPTH) return null;
        out += c + newline();
        i++;
      }
    } else if (c === '}' || c === ']') {
      depth--;
      out += newline() + c;
      i++;
    } else if (c === ',') {
      out += ',' + newline();
      i++;
    } else if (c === ':') {
      out += ': ';
      i++;
    } else {
      let j = i + 1;
      while (j < n && !TOKEN_END.test(text[j]!)) j++;
      out += text.slice(i, j);
      i = j;
    }
    if (out.length > MAX_PRETTY) return null;
  }
  return out;
}

// ---- Answers ----

/** A fenced block the reader can copy with one tap, safe for any content. */
export function codeBlock(text: string, lang = 'text'): string {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export async function answerText(intent: TextIntent): Promise<ToolAnswer> {
  switch (intent.kind) {
    case 'count': {
      const c = countText(intent.text);
      return {
        tool: 'text',
        markdown: `**${plural(c.words, 'word')}**, ${plural(c.characters, 'character')} (${c.nonSpace.toLocaleString('en-US')} without spaces), ${plural(c.sentences, 'sentence')}, ${plural(c.lines, 'line')}.`,
        card: {
          label: 'Word count',
          headline: plural(c.words, 'word'),
          rows: [
            { label: 'Characters', value: c.characters.toLocaleString('en-US') },
            { label: 'Without spaces', value: c.nonSpace.toLocaleString('en-US') },
            { label: 'Sentences', value: c.sentences.toLocaleString('en-US') },
            { label: 'Lines', value: c.lines.toLocaleString('en-US') },
          ],
        },
      };
    }
    case 'case': {
      const name = { upper: 'Uppercase', lower: 'Lowercase', title: 'Title case', sentence: 'Sentence case' }[intent.to];
      return { tool: 'text', markdown: `${name}:\n\n${codeBlock(changeCase(intent.text, intent.to))}` };
    }
    case 'base64': {
      if (intent.direction === 'encode') return { tool: 'text', markdown: `Base64:\n\n${codeBlock(base64Encode(intent.text))}` };
      const out = base64Decode(intent.text);
      return out === null
        ? { tool: 'text', markdown: 'That isn’t Base64 for text: it has characters Base64 doesn’t use, or it decodes to binary data rather than UTF-8 text.' }
        : { tool: 'text', markdown: `Decoded from Base64:\n\n${codeBlock(out)}` };
    }
    case 'url': {
      if (intent.direction === 'encode') return { tool: 'text', markdown: `URL-encoded:\n\n${codeBlock(encodeURIComponent(intent.text))}` };
      const out = urlDecode(intent.text);
      return out === null
        ? { tool: 'text', markdown: 'That can’t be URL-decoded: a % sign isn’t followed by a valid escape.' }
        : { tool: 'text', markdown: `URL-decoded:\n\n${codeBlock(out)}` };
    }
    case 'hash': {
      const hex = await hashText(intent.text, intent.algorithm);
      return { tool: 'text', markdown: `${intent.algorithm} of the UTF-8 text (hex):\n\n${codeBlock(hex)}` };
    }
    case 'json': {
      const r = checkJson(intent.text);
      if (!r.ok) return { tool: 'text', markdown: `**Not valid JSON**: ${r.error}` };
      return r.pretty === null
        ? { tool: 'text', markdown: 'Valid JSON. It’s too large or too deeply nested to show formatted here.' }
        : { tool: 'text', markdown: `Valid JSON:\n\n${codeBlock(r.pretty, 'json')}` };
    }
  }
}
