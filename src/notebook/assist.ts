/**
 * Notebook help: the loaded model writes Python for a cell from what the cell says it should do
 * (a comment, perhaps with some code). As with writing help, the result is a preview the person
 * accepts; nothing runs until they run the cell. The request follows marimo's rules, so a
 * suggestion doesn't define a name another cell already defines.
 */
import type { ChatTurn } from '../llm/protocol';

export interface CodeRequest {
  turns: ChatTurn[];
  maxNewTokens: number;
  temperature: number;
}

/** What the other cells offer: names defined there, with the cell that defines them. */
export interface NotebookContext {
  /** The cell's text: a comment saying what it should do, and any code so far. */
  cell: string;
  /** Names the other cells define. */
  defined: string[];
  /** The other cells' code, in order, for context (cut to fit). */
  others: string[];
}

export const CODE_RULES =
  'Reply with Python code only, no explanations and no Markdown fences. Use only the standard library. ' +
  'Keep it short. End the cell with an expression to show its result when there is one.';

/** A cell asking for help: one with something written in it. */
export function canSuggest(cell: string): boolean {
  return cell.trim().length >= 4;
}

/**
 * The request for a cell's code, or null when the cell itself doesn't fit: the reply replaces the
 * whole cell, so the model must see all of it. Other cells are context, cut to the room left.
 */
export function codeRequest(ctx: NotebookContext, promptChars: number, system = '', narrow = false): CodeRequest | null {
  const head = system.trim() ? `${system.trim()}\n\n${CODE_RULES}` : CODE_RULES;
  const room = Math.max(200, promptChars - head.length - 600);
  const names = ctx.defined.length ? ctx.defined.slice(0, 40).join(', ') : '';
  const cell = ctx.cell.trim();
  if (cell.length > room) return null;
  // The cells right before matter most: keep the latest that fit.
  let others = '';
  const space = Math.min(room / 2, room - cell.length);
  for (let i = ctx.others.length - 1; i >= 0; i--) {
    const block = `${ctx.others[i]!.trim()}\n\n`;
    if (!block.trim() || others.length + block.length > space) continue;
    others = block + others;
  }
  const ask =
    (others ? `Other cells of the notebook:\n<<<\n${others.trim()}\n>>>\n\n` : '') +
    (names
      ? `These names are already defined by other cells. Use them as they are, and don't assign, import or define any of them again: ${names}.\n\n`
      : '') +
    `Write the code for this cell. It says what it should do:\n<<<\n${cell}\n>>>\n\n` +
    `Reply with the whole cell${narrow ? ', in at most 10 lines' : ''}: keep its comments, then the code.`;
  return {
    turns: [
      { role: 'system', content: head },
      { role: 'user', content: ask },
    ],
    maxNewTokens: narrow ? 200 : 400,
    temperature: 0.2,
  };
}

/** What explaining a cell's error needs: the cell, its error, and the names other cells define. */
export interface ErrorContext {
  cell: string;
  error: string;
  defined: string[];
}

export const EXPLAIN_RULES =
  'Explain in plain words, in at most three short sentences, why this Python cell failed and how to fix it. ' +
  "Name the line or the name involved. Don't rewrite the whole cell; a short snippet in backticks is fine. " +
  'In this notebook each name is defined in one cell only, and names starting with _ stay in their cell.';

/**
 * The request to explain a cell's error, or null when the cell doesn't fit. The error is cut from
 * its start, since a traceback's last lines say what went wrong.
 */
export function explainRequest(ctx: ErrorContext, promptChars: number, system = ''): CodeRequest | null {
  const head = system.trim() ? `${system.trim()}\n\n${EXPLAIN_RULES}` : EXPLAIN_RULES;
  // 400 for the turn wrappers, the reply's chat template and the question around the cell.
  let room = Math.max(200, promptChars - head.length - 400);
  const cell = ctx.cell.trim();
  const full = ctx.error.trim();
  // The error's last lines are what the model explains, so the cell has to leave room for them.
  const need = Math.min(full.length, ERROR_MIN);
  if (cell.length + need > room) return null;
  room -= cell.length;
  // Names help but aren't needed: they get what's left after the error's minimum, up to a cap.
  const names = namesLine(ctx.defined, Math.min(NAMES_MAX, room - need));
  room -= names.length;
  const left = Math.min(1500, room);
  const error = full.length > left ? `…${full.slice(full.length - left + 1)}` : full;
  return {
    turns: [
      { role: 'system', content: head },
      { role: 'user', content: `${names}This cell:\n<<<\n${cell}\n>>>\n\nfailed with:\n<<<\n${error}\n>>>\n\nWhy, and how do I fix it?` },
    ],
    maxNewTokens: 200,
    temperature: 0.2,
  };
}

const ERROR_MIN = 200;
const NAMES_MAX = 600;

/** "Names other cells define: …" with as many names as fit in `chars` (at most 40), or ''. */
function namesLine(defined: string[], chars: number): string {
  const lead = 'Names other cells define: ';
  const tail = '.\n\n';
  let line = '';
  for (const name of defined.slice(0, 40)) {
    const next = line ? `${line}, ${name}` : name;
    // A long name that doesn't fit is skipped; a shorter one after it may still fit.
    if (lead.length + next.length + tail.length > chars) continue;
    line = next;
  }
  return line ? `${lead}${line}${tail}` : '';
}

/** A whole opener ("Sure!", "Certainly.", "Sure, here's why:"), never the start of a sentence. */
const PREAMBLE =
  /^(?:(?:sure|certainly|of course|okay)\b[!.,:]?\s*)?(?:here(?:'|’)s|here is)\b[^\n.!?:]*[.!:]\s*|^(?:sure|certainly|of course|okay)[!.:]\s*/i;
const REASONING = /^<think>[\s\S]*?(?:<\/think>|$)/;

/** A reply as an explanation to show: reasoning and a preamble taken off, or '' if it isn't one. */
export function cleanExplanation(raw: string): string {
  let t = raw.replace(/\r\n?/g, '\n').trim();
  // Either may come first ("Sure! <think>…</think> …"), so take them off until neither is left.
  for (let before = ''; before !== t; ) {
    before = t;
    t = t.replace(REASONING, '').trim().replace(PREAMBLE, '').trim();
  }
  if (!t || LEAK.test(t)) return '';
  t = firstSentences(t, 3);
  return t.length > 1200 ? `${t.slice(0, 1200).replace(/\s+\S*$/, '')}…` : t;
}

/** A period that ends one of these doesn't end the sentence: "e.g. Counter". */
const ABBREVIATION = /(?:^|[^a-z])(?:e\.g|i\.e|etc|vs|cf|incl|approx|fig|eq|no|mr|mrs|ms|dr)$/i;

/**
 * The text up to the end of its `n`th sentence. A sentence ends at . ! or ? followed by a space
 * and more text (models often start one with a lowercase name); an abbreviation such as e.g. and
 * code in backticks or a fenced block don't count.
 */
export function firstSentences(text: string, n: number): string {
  const masked = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, (m) => 'x'.repeat(m.length));
  const end = /[.!?](?=\s+\S)/g;
  for (let i = 0, m = end.exec(masked); m; m = end.exec(masked)) {
    if (m[0] === '.' && ABBREVIATION.test(masked.slice(0, m.index))) continue;
    if (++i === n) return text.slice(0, m.index + 1);
  }
  return text;
}

const LEAK = /<\|[a-z_]+\|>|<\/?s>|\[\/?INST\]|^(?:assistant|user|system)\s*:/im;

/** Reasoning, a preamble, Markdown fences or a sign-off taken off a reply, leaving the code. */
export function cleanCode(raw: string): string {
  // Reasoning comes first, before any code; tags later on may be in the code's own strings.
  let t = raw.replace(/\r\n?/g, '\n').replace(/^\s*<think>[\s\S]*?(?:<\/think>|$)/, '');
  // The first fenced block, when there is one: models often explain around it. It closes on a
  // line of its own, of the same character and at least as long as the opening.
  // A fence inside the code's own strings (an unfenced reply) isn't one.
  const masked = maskStrings(t);
  const opens = /(?:^|\n)(([`~])\2{2,})[ \t]*(?:python|py|python3)?[ \t]*\n([\s\S]*?)(?:\n\1\2*[ \t]*(?=\n|$)|$)/gi;
  let fence: RegExpExecArray | null = null;
  for (let m = opens.exec(t); m; m = opens.exec(t)) {
    const at = m.index + (m[0].startsWith('\n') ? 1 : 0);
    if (masked[at] === t[at]) {
      fence = m;
      break;
    }
    opens.lastIndex = at + 1;
  }
  if (fence?.[3] !== undefined) t = fence[3];
  else t = t.trim().replace(/^(?:sure|certainly|of course|here(?:'s| is)|below is)[^\n]*:\s*\n+/i, '');
  return t.replace(/^\s*\n/, '').trimEnd();
}

export type CodeCheck = { ok: true; code: string } | { ok: false; reason: string };

/**
 * Whether a cleaned reply can be offered: some code, not too long, no chat-template text, valid
 * Python (`analysis`, from Python's own parser, when Python is running), and no name another
 * cell defines (read with `roughDefs` when Python isn't running).
 */
export function checkCode(code: string, defined: string[], analysis?: { defs: string[]; missing?: string[]; error?: string }, others: string[] = []): CodeCheck {
  const fail = (reason: string): CodeCheck => ({ ok: false, reason });
  if (!code.trim() || !/^\s*[^#\s]/m.test(code)) return fail('no code');
  if (code.length > 4000 || code.split('\n').length > 80) return fail('too long');
  if (LEAK.test(code)) return fail('prompt text in reply');
  if (analysis?.error) return fail(analysis.error);
  // Without Python's parser, at least catch a reply cut off inside brackets. An f-string (or
  // t-string) can hold code and nested quotes in its braces, which masking can't follow, so code
  // with one is left to Python's own check on Run rather than risk rejecting valid code.
  // Prefixes are looked for in the masked code with comments cut, so `# f"hi"` or `"say f'x'"`
  // doesn't count.
  if (!analysis) {
    const masked = maskStrings(code);
    const live = masked.split('\n').map((l) => l.split('#')[0]!).join('\n');
    if (!FORMAT_STRING.test(live) && bracketDepth(masked) > 0) return fail('unclosed bracket');
  }
  const clash = (analysis?.defs ?? roughDefs(code)).filter((d) => defined.includes(d));
  if (clash.length) return fail(`redefines ${clash.join(', ')}`);
  // A name it reads that no other cell defines, and that isn't a builtin, would be a NameError on
  // Run. Only with Python's analysis. A name that appears anywhere in another cell's text passes:
  // `defined` may come from the rough reading of a cell that doesn't parse, which can miss some.
  const unknown = (analysis?.missing ?? []).filter((n) => !defined.includes(n) && !others.some((o) => mentions(o, n)));
  if (unknown.length) return fail(`uses ${unknown.join(', ')}, which no cell defines`);
  return { ok: true, code };
}

/** Whether a name appears in code as a whole word. A Python name is letters (of any script),
 * digits, combining marks and connectors such as `_`, none of which a regular expression treats
 * specially; a mark after it (`x\u0301`) makes it a different name. */
function mentions(code: string, name: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}\\p{Pc}])${name}(?![\\p{L}\\p{N}\\p{M}\\p{Pc}])`, 'u').test(code);
}

/** The reply as the cell's new text: any of the person's own comments the model dropped go back on top. */
export function mergeWithCell(cell: string, code: string): string {
  const comments = cell
    .split('\n')
    .filter((l) => /^\s*#/.test(l))
    .map((l) => l.trim());
  const lines = new Set(code.split('\n').map((l) => l.trim()));
  const missing = comments.filter((c) => !lines.has(c));
  return missing.length ? `${missing.join('\n')}\n${code}` : code;
}

/**
 * The names a cell defines at its top level, read without Python (which may not be running):
 * assignments, def, class, import and for targets. Python's analysis is exact; this only steers
 * the model away from names that are taken.
 */
export function roughDefs(code: string): string[] {
  const out = new Set<string>();
  // Text inside strings isn't code: `report = """\nn = 20\n"""` defines only `report`.
  // Blocks under `if`, `for`, `with` and `try` still bind module names; a def or class body doesn't.
  const scopes: number[] = [];
  for (const { indent, text: line } of statements(maskStrings(code))) {
    while (scopes.length && indent <= scopes[scopes.length - 1]!) scopes.pop();
    if (scopes.length) continue;
    if (/^(?:async\s+)?(?:def|class)\b/.test(line)) scopes.push(indent);
    let m = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/.exec(line);
    if (m) out.add(m[1]!);
    m = /^import\s+(.+)$/.exec(line);
    if (m) for (const part of m[1]!.split(',')) out.add((/\bas\s+(\w+)/.exec(part)?.[1] ?? part.trim().split('.')[0]!).trim());
    m = /^from\s+\S+\s+import\s+\(?([^)#]+)/.exec(line);
    if (m) for (const part of m[1]!.split(',')) out.add((/\bas\s+(\w+)/.exec(part)?.[1] ?? part.trim()).trim());
    m = /^for\s+(.+?)\s+in\s/.exec(line);
    if (m) for (const n of m[1]!.split(/[\s,()]+/)) if (n) out.add(n);
    m = /^((?:[A-Za-z_]\w*\s*,\s*)*[A-Za-z_]\w*)\s*(?:[-+*/%&|^@]|\/\/|\*\*|>>|<<)?=(?!=)/.exec(line);
    if (m) {
      for (const n of m[1]!.split(',')) out.add(n.trim());
      // Chained: `a = b = 1` defines both.
      let rest = line.slice(m[0].length);
      for (let c = TARGET.exec(rest); c; c = TARGET.exec(rest)) {
        for (const n of c[1]!.split(',')) out.add(n.trim());
        rest = rest.slice(c[0].length);
      }
    }
    // Annotated: `x: int = 1` (and `x: int`), but not `else:` and the like.
    m = /^([A-Za-z_]\w*)\s*:(?!=)/.exec(line);
    if (m && !KEYWORDS.has(m[1]!)) out.add(m[1]!);
  }
  return [...out].filter((n) => /^[A-Za-z_]\w*$/.test(n) && !n.startsWith('_'));
}

/**
 * The code's logical statements, with the indentation of their first line: a line inside open
 * brackets, or after a trailing backslash, joins the one before it. So `sorted(data,\n
 * reverse=True)` is one statement that binds nothing new, and `a = \\\nb = 1` binds both names.
 * Expects code whose strings are masked; comments are dropped.
 */
/** A string prefix that makes it an f-string or t-string: `f'`, `rf"`, `T'` and so on. */
const FORMAT_STRING = /(?<![\w])(?:[rR]?[fFtT]|[fFtT][rR])['"]/;

/** How many brackets are still open at the end of string-masked code; comments don't count. */
function bracketDepth(masked: string): number {
  let depth = 0;
  for (const line of masked.split('\n'))
    for (const ch of line.split('#')[0]!) depth = Math.max(0, depth + ('([{'.includes(ch) ? 1 : ')]}'.includes(ch) ? -1 : 0));
  return depth;
}

function statements(masked: string): { indent: number; text: string }[] {
  const out: { indent: number; text: string }[] = [];
  let depth = 0;
  let joined = false;
  for (const raw of masked.split('\n')) {
    const live = raw.split('#')[0]!;
    const continued = (depth > 0 || joined) && out.length > 0;
    for (const ch of live) depth = Math.max(0, depth + ('([{'.includes(ch) ? 1 : ')]}'.includes(ch) ? -1 : 0));
    joined = /\\\s*$/.test(live);
    const text = live.replace(/\\\s*$/, ' ');
    if (continued) out[out.length - 1]!.text += ` ${text.trim()}`;
    else if (text.trim()) out.push({ indent: text.length - text.trimStart().length, text: text.trim() });
  }
  return out;
}

const TARGET = /^\s*((?:[A-Za-z_]\w*\s*,\s*)*[A-Za-z_]\w*)\s*=(?!=)/;
// Hard keywords only: `match` and `case` are soft, so `match: int = 1` defines `match`.
const KEYWORDS = new Set(['else', 'try', 'finally', 'lambda', 'except', 'with', 'while', 'if', 'elif', 'for']);

/**
 * The code with what's inside its string literals blanked out (newlines kept, so lines still line
 * up), and comments left alone. A close reading, not Python's tokenizer: enough to tell code from
 * text that only looks like it.
 */
export function maskStrings(code: string): string {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === '#') {
      const end = code.indexOf('\n', i);
      const stop = end < 0 ? code.length : end;
      out += code.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch !== '"' && ch !== "'") {
      out += ch;
      i++;
      continue;
    }
    const triple = code.startsWith(ch.repeat(3), i);
    const quote = triple ? ch.repeat(3) : ch;
    out += quote;
    i += quote.length;
    while (i < code.length) {
      if (code[i] === '\\') {
        out += code[i + 1] === '\n' ? ' \n' : '  ';
        i += 2;
        continue;
      }
      if (code.startsWith(quote, i)) {
        out += quote;
        i += quote.length;
        break;
      }
      // A one-line string ends at the line's end even when it isn't closed.
      if (code[i] === '\n' && !triple) break;
      out += code[i] === '\n' ? '\n' : ' ';
      i++;
    }
  }
  return out.slice(0, code.length);
}
