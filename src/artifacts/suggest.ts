/**
 * Writing help for documents: the deterministic half of the suggestion pipeline (see
 * docs/artifacts.md). Code decides what to ask for and builds a narrow prompt; the model only
 * fills text; code cleans the reply and checks it before the person ever sees it. Everything
 * here is pure, so each rule is tested without a model.
 */

import type { ChatTurn } from '../llm/protocol';

export { paramsB } from '../llm/catalog';

export type WriteAction = 'continue' | 'rewrite' | 'shorten' | 'outline';

export interface ActionInfo {
  id: WriteAction;
  label: string;
  /** Smallest model, in billions of parameters, the action is offered with. */
  minParams: number;
}

export const ACTIONS: Record<WriteAction, ActionInfo> = {
  continue: { id: 'continue', label: 'Continue writing', minParams: 0.5 },
  outline: { id: 'outline', label: 'Outline from the title', minParams: 0.5 },
  rewrite: { id: 'rewrite', label: 'Rewrite more clearly', minParams: 1 },
  shorten: { id: 'shorten', label: 'Make shorter', minParams: 1 },
};

/** Where the person is in the document when they ask. All text is Markdown. */
export interface WriteContext {
  title: string;
  /** Everything before the cursor (or the selection). */
  before: string;
  /** The selected text; empty when nothing is selected. */
  selected: string;
  /** Everything after the cursor or selection. */
  after: string;
  /** The selection lies inside one paragraph or heading (so the result must stay inline). */
  inline: boolean;
  /** What is being written: a document (the default), or one slide of a deck. */
  kind?: 'doc' | 'slides';
}

/** The actions that fit this context and model, in menu order. None without a model. */
export function availableActions(ctx: WriteContext, params: number): WriteAction[] {
  if (params <= 0) return [];
  const ids: WriteAction[] = [];
  if (ctx.selected.trim()) {
    if (ctx.selected.trim().length >= 20) ids.push('rewrite', 'shorten');
  } else {
    if (ctx.kind !== 'slides' && !ctx.before.trim() && !ctx.after.trim() && cleanTitleWords(ctx.title)) ids.push('outline');
    if (ctx.before.trim()) ids.push('continue');
  }
  return ids.filter((id) => params >= ACTIONS[id].minParams);
}

function cleanTitleWords(title: string): string {
  const t = title.trim();
  return /^untitled document$/i.test(t) ? '' : t;
}

// ---- Prompts ----

/**
 * The rules a suggestion's checks depend on. They always follow the person's own system prompt
 * (or stand alone when it's off): turning that off must not turn these off.
 */
export const WRITING_RULES =
  'You help a person write a document. Reply with only the requested text, in Markdown. ' +
  'No preamble, no explanation, no notes, and no quotes or code fences around it.';

/** Whether the text before the cursor stops mid-sentence, so the continuation finishes it. */
export function midSentence(before: string): boolean {
  if (!before.trim() || /\n\s*$/.test(before)) return false;
  const lastLine = before.split('\n').pop() ?? '';
  // After a heading, a list item or a code line, what comes next is a new block.
  if (/^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|```|~~~|\|)/.test(lastLine)) return false;
  return !/[.!?…:;"”')\]]\s*$/.test(lastLine);
}

/** The level of the heading the cursor is under (0 when none). */
export function sectionLevel(before: string): number {
  let level = 0;
  let fenced = false;
  for (const line of before.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^(#{1,6})\s/.exec(line);
    if (h?.[1]) level = h[1].length;
  }
  return level;
}

/** The last `chars` characters, starting at a paragraph or line break where possible. */
export function tail(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const cut = text.slice(text.length - chars);
  const brk = cut.search(/\n\n|\n/);
  return brk >= 0 && brk < chars / 2 ? cut.slice(brk).replace(/^\n+/, '') : cut;
}

export interface Request {
  turns: ChatTurn[];
  maxNewTokens: number;
  temperature: number;
}

/** Characters a request's own instructions take, besides the system prompt. */
const INSTRUCTIONS = 600;
/** The least document text a suggestion is worth asking for. */
const MIN_TEXT = 400;

/** How much of the document a prompt of `promptChars` characters can carry, after the instructions. */
export function textRoom(promptChars: number): number {
  return Math.max(MIN_TEXT, promptChars - INSTRUCTIONS);
}

/** The most system prompt a prompt of `promptChars` characters can carry and still hold the least document text. */
export function systemFits(promptChars: number): number {
  return Math.max(0, promptChars - INSTRUCTIONS - MIN_TEXT - 2);
}

/** Characters the person's system prompt adds in front of the writing rules: the document gets what's left. */
export function systemChars(system: string): number {
  return system.trim() ? system.trim().length + 2 : 0;
}

/**
 * The prompt for an action. `promptChars` is how much text the prompt may carry; `narrow` asks
 * for less, for the one retry after a failed check. `system` is the person's system prompt,
 * filled in for writing; the writing rules always follow it.
 */
export function buildRequest(action: WriteAction, ctx: WriteContext, promptChars: number, narrow = false, system = ''): Request {
  const head = system.trim() ? `${system.trim()}\n\n${WRITING_RULES}` : WRITING_RULES;
  const room = textRoom(promptChars - systemChars(system));
  const slides = ctx.kind === 'slides';
  const title = ctx.title.trim() ? `${slides ? 'Deck' : 'Document'} title: ${ctx.title.trim()}\n\n` : '';
  let ask: string;
  let maxNewTokens: number;
  let temperature = 0.3;
  switch (action) {
    case 'continue': {
      if (slides) {
        ask =
          `${title}This slide so far, up to the person's cursor:\n<<<\n${tail(ctx.before, room)}\n>>>\n\n` +
          `Write the next ${narrow ? 'one or two' : 'one to three'} bullet points for this slide, each on its own line starting with "- ". ` +
          "Short phrases, not paragraphs. Same language. Don't repeat what's already there. Don't add a heading.";
        maxNewTokens = narrow ? 60 : 120;
        temperature = 0.6;
        break;
      }
      const unfinished = midSentence(ctx.before);
      ask =
        `${title}The document so far, up to the person's cursor:\n<<<\n${tail(ctx.before, room)}\n>>>\n\n` +
        (unfinished
          ? 'Finish the unfinished sentence, then at most two more sentences in the same paragraph.'
          : narrow
            ? 'Write one or two sentences that come next.'
            : 'Write the next paragraph: at most four sentences.') +
        " Same language, voice and style. Don't repeat what's already written. Don't add a heading.";
      maxNewTokens = narrow ? 80 : 160;
      temperature = 0.6;
      break;
    }
    case 'rewrite':
    case 'shorten': {
      const sel = ctx.selected.trim().slice(0, room);
      const how =
        action === 'rewrite'
          ? 'Rewrite this text so it is clearer and reads well. Keep its meaning, facts, names, numbers, language and Markdown formatting.'
          : `Make this text shorter${narrow ? ', about half as long' : ''}. Keep the main points, facts, names, numbers, language and Markdown formatting.`;
      ask =
        `${title}${how}${ctx.inline ? ' Reply with a single paragraph.' : ''}\n\n<<<\n${sel}\n>>>`;
      maxNewTokens = Math.min(700, Math.ceil(sel.length / 3) + 48);
      break;
    }
    case 'outline':
      ask =
        `Write an outline for a document titled "${ctx.title.trim()}". ` +
        `Use ${narrow ? '3' : '3 to 6'} section headings starting with "## ", each followed by 1 to 3 short "- " bullet points of what the section covers. Nothing else.`;
      maxNewTokens = narrow ? 200 : 320;
      temperature = 0.5;
      break;
  }
  return {
    turns: [
      { role: 'system', content: head },
      { role: 'user', content: ask },
    ],
    maxNewTokens,
    temperature,
  };
}

// ---- Clean up ----

const PREAMBLE =
  /^(?:sure|certainly|of course|okay|ok|absolutely|here(?:'s| is| are)|below is|the (?:rewritten|shortened|shorter|revised|continued|next)|rewritten|shortened|revised|continuation|outline)\b[^\n]*:\s*\n+/i;
const SIGNOFF = /\n+(?:i hope|let me know|feel free|hope this|this (?:version|rewrite|outline)|note:)[^\n]*$/i;

/**
 * Deterministic tidying of a reply: drop reasoning, a stray preamble or sign-off, a code fence or
 * quotes around everything, and (for a continuation) an echo of the text before the cursor and an
 * unfinished last sentence.
 */
export function cleanOutput(raw: string, action: WriteAction, ctx: WriteContext, truncated: boolean): string {
  let t = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').replace(/\r\n?/g, '\n');
  // A reply cut off just after a line break still ends with a whole line.
  const endsLine = /\n[ \t]*$/.test(t);
  t = t.trim();
  for (let i = 0; i < 2; i++) t = t.replace(PREAMBLE, '').trim();
  t = t.replace(SIGNOFF, '').trim();
  const fence = /^(`{3,}|~{3,})[\w-]*\n([\s\S]*?)\n\1\s*$/.exec(t);
  if (fence?.[2] !== undefined) t = fence[2].trim();
  t = t.replace(/^<<<\s*|\s*>>>$/g, '').trim();
  if (/^(["“])[\s\S]*["”]$/.test(t) && !/["“”]/.test(t.slice(1, -1))) t = t.slice(1, -1).trim();

  if (action === 'continue') {
    // A small model often starts by repeating the end of the text it was given.
    const end = ctx.before.trimEnd();
    for (let n = Math.min(end.length, t.length, 200); n >= 6; n--) {
      const echo = end.slice(end.length - n);
      const atWord = n === end.length || /\s/.test(end[end.length - n - 1] ?? '');
      if (atWord && t.startsWith(echo) && (t.length === n || /[\s,.;:!?]/.test(t[n] ?? ''))) {
        t = t.slice(n).trim();
        break;
      }
    }
    if (ctx.kind === 'slides') {
      // Bullet points are phrases, not sentences: keep every line, except an unfinished last one.
      if (truncated && !endsLine) t = t.replace(/\n?[^\n]*$/, '').trim();
    } else {
      // End at a complete sentence when there is one; a fragment that finishes the person's own
      // sentence may have none.
      t = lastSentence(t) || (truncated ? '' : t);
    }
  } else if (action === 'outline') {
    // Headings under the title: a top-level "# " becomes "## ".
    t = t.replace(/^# /gm, '## ');
    if (truncated) t = t.replace(/\n[^\n]*$/, '').trim();
  } else if (truncated) {
    t = lastSentence(t);
  }
  return t;
}

/** Up to and including the last complete sentence; empty if there is none. */
export function lastSentence(text: string): string {
  const m = /^[\s\S]*[.!?…](?:["”’')\]*_]*)(?=\s|$)/.exec(text);
  return m ? m[0].trim() : '';
}

// ---- Check ----

export type Check = { ok: true; text: string } | { ok: false; reason: string };

const LEAK = /<\|[a-z_]+\|>|<\/?s>|\[\/?INST\]|^(?:assistant|user|system)\s*:/im;

/** Whether `text` repeats one sentence or line three or more times: a small model stuck in a loop. */
export function loops(text: string): boolean {
  const seen = new Map<string, number>();
  for (const part of text.split(/(?<=[.!?])\s+|\n+/)) {
    const k = part.trim().toLowerCase();
    if (k.length < 8) continue;
    const n = (seen.get(k) ?? 0) + 1;
    if (n >= 3) return true;
    seen.set(k, n);
  }
  return false;
}

/**
 * Whether a code fence is left open. A fence can sit inside a list item or a quote, so indent and
 * container markers before it count. A closing fence starts no list item, sits in as many quotes
 * as its opener, and closes a top-level fence only at the top level (0 to 3 spaces): inside a code
 * block, "- ```" is just text. A fence indented four or more spaces with no marker on its line is
 * read both ways (inside a list item it's a fence, elsewhere it's indented code), and a reply is
 * rejected if either reading leaves a block open: stricter than Markdown, which can only reject a
 * reply, never let a broken one through.
 */
/** Whether `text` ends inside a fenced code block, read either way an indented fence can go. */
export function inCodeBlock(text: string): boolean {
  return unclosedFence(text, true) || unclosedFence(text, false);
}

function unclosedFence(text: string, deepIsFence: boolean): boolean {
  let open: { char: string; len: number; quotes: number; nested: boolean } | null = null;
  for (const line of text.split('\n')) {
    const m = /^([ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?[ \t>]*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    const prefix = m[1] ?? '';
    const run = m[2] ?? '';
    const list = /[-*+]|\d+[.)]/.test(prefix);
    const quotes = prefix.split('>').length - 1;
    const deep = !list && !quotes && prefix.length > 3;
    if (deep && !deepIsFence) continue;
    if (!open) {
      open = { char: run[0] ?? '`', len: run.length, quotes, nested: list || quotes > 0 || deep };
    } else if (
      run[0] === open.char &&
      run.length >= open.len &&
      !(m[3] ?? '').trim() &&
      !list &&
      quotes === open.quotes &&
      (open.nested || prefix.length <= 3)
    ) {
      open = null;
    }
  }
  return open !== null;
}

/** Markdown structure every suggestion must keep: closed code fences and closed links. */
export function markdownProblem(text: string): string | null {
  if (inCodeBlock(text)) return 'unclosed code block';
  if (/\[[^\]\n]*\]\([^)\n]*$/m.test(text) || /\[[^\]\n]*$/m.test(text.replace(/\[[ xX]\]/g, '')))
    return 'unclosed link';
  if (/<\/?(?:script|iframe|style|object|embed|form)\b/i.test(text)) return 'raw HTML';
  return null;
}

/** The checks a cleaned suggestion must pass before it's shown. */
export function checkOutput(text: string, action: WriteAction, ctx: WriteContext): Check {
  const fail = (reason: string): Check => ({ ok: false, reason });
  if (!text.trim()) return fail('empty');
  if (LEAK.test(text)) return fail('prompt text in reply');
  if (loops(text)) return fail('repeats itself');
  const md = markdownProblem(text);
  if (md) return fail(md);
  const headings = [...text.matchAll(/^(#{1,6})\s+\S/gm)].map((m) => m[1]?.length ?? 0);

  switch (action) {
    case 'continue': {
      if (ctx.kind === 'slides') {
        const lines = text.split('\n').filter((l) => l.trim());
        if (!lines.length || lines.length > 4) return fail('wrong number of bullets');
        if (lines.some((l) => !/^\s{0,3}[-*+]\s+\S/.test(l))) return fail('not bullet points');
        // "- ---" or "- - -" is a rule, which would start a new slide; so is a bullet holding one.
        const rule = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
        // Checked as given and as they will be written ("* - -" becomes "- - -").
        const written = lines.map((l) => l.replace(/^\s{0,3}[*+]\s/, '- '));
        if ([...lines, ...written].some((l) => rule.test(l) || rule.test(l.replace(/^\s{0,3}[-*+]\s+/, '')))) return fail('a rule, not bullet points');
        // A heading in a bullet ("- ## Next", "- > ## Next", "- - ## Next") can start a new slide
        // too (Marp's headingDivider).
        if (lines.some((l) => /^\s{0,3}[-*+]\s+(?:(?:>|[-*+]\s|\d{1,9}[.)]\s)\s*)*#{1,6}(?:\s|$)/.test(l))) return fail('a heading, not bullet points');
        if (lines.some((l) => l.length > 160)) return fail('bullet too long');
        return { ok: true, text: written.join('\n') };
      }
      if (text.length < 15) return fail('too short');
      if (text.length > 1500) return fail('too long');
      if (headings.length) return fail('adds a heading');
      if (midSentence(ctx.before) && /\n\s*\n/.test(text.split(/(?<=[.!?])\s/)[0] ?? '')) return fail('breaks the sentence');
      return { ok: true, text };
    }
    case 'rewrite':
    case 'shorten': {
      const src = ctx.selected.trim();
      const ratio = text.length / Math.max(1, src.length);
      if (normalize(text) === normalize(src)) return fail('unchanged');
      if (action === 'shorten' && ratio > 0.9) return fail('not shorter');
      if (action === 'shorten' && ratio < 0.15) return fail('too short');
      if (action === 'rewrite' && (ratio < 0.4 || ratio > 2)) return fail('length changed too much');
      const srcHeadings = [...src.matchAll(/^(#{1,6})\s+\S/gm)].length;
      // Inside one block (text in a heading included), the reply goes into that block.
      if (ctx.inline && (/\n\s*\n/.test(text) || headings.length > srcHeadings || startsBlock(text)))
        return fail('not a single paragraph');
      if (headings.length > srcHeadings) return fail('adds a heading');
      // Whole blocks are replaced as they are: a heading left out would become plain text.
      if (!ctx.inline && headings.length < srcHeadings) return fail('drops a heading');
      return { ok: true, text };
    }
    case 'outline': {
      const lines = text.split('\n').filter((l) => l.trim());
      if (headings.length < 2 || headings.length > 8) return fail('wrong number of sections');
      if (headings.some((h) => h < 2)) return fail('heading above the title');
      if (lines.some((l) => !/^\s*(?:#{2,4}\s+\S|[-*+]\s+\S|\d+[.)]\s+\S)/.test(l))) return fail('not an outline');
      if (lines.some((l) => l.length > 160)) return fail('line too long');
      return { ok: true, text };
    }
  }
}

/** Whether a line after the first starts a new Markdown block, or a heading has text under it. */
function startsBlock(text: string): boolean {
  const lines = text.trim().split('\n');
  if (lines.length < 2) return false;
  if (/^\s{0,3}#{1,6}\s/.test(lines[0] ?? '')) return true;
  const block = /^\s{0,3}(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|`{3}|~{3}|(?:[-*_=]\s*){3,}$|[=-]+\s*$)/;
  return lines.slice(1).some((l) => block.test(l));
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** How a suggestion goes into the document. */
export function joinContinuation(text: string, ctx: WriteContext): { text: string; inline: boolean } {
  if (ctx.kind !== 'slides' && midSentence(ctx.before)) {
    const space = /\s$/.test(ctx.before) || /^[,.;:!?)]/.test(text) ? '' : ' ';
    return { text: space + text, inline: true };
  }
  return { text, inline: false };
}
