/**
 * A small Markdown parser for model output. It produces a plain tree that the UI renders as
 * elements (never as HTML strings), so nothing a model writes can inject markup. It copes with
 * text that is still streaming in, e.g. an unterminated code fence.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'del'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'br' };

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'code'; lang: string; v: string; open: boolean }
  | { t: 'quote'; c: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][]; align: ('left' | 'center' | 'right' | null)[] }
  | { t: 'think'; c: Block[]; open: boolean }
  | { t: 'hr' };

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const UL = /^\s*[-*+]\s+(.*)$/;
const OL = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function parseMarkdown(src: string): Block[] {
  // Reasoning models wrap their thoughts in <think>…</think>; show those separately.
  const start = thinkStart(src);
  if (start >= 0) {
    const open = start + '<think>'.length;
    const close = src.indexOf('</think>', open);
    const body = src.slice(open, close < 0 ? undefined : close).trim();
    const blocks = parseBlocks(src.slice(0, start).split('\n'));
    if (body) blocks.push({ t: 'think', c: parseBlocks(body.split('\n')), open: close < 0 });
    return close < 0 ? blocks : blocks.concat(parseBlocks(src.slice(close + '</think>'.length).split('\n')));
  }
  return parseBlocks(src.split('\n'));
}

/**
 * Where a reasoning block starts: a <think> tag at the start of a line, outside any code fence.
 * One inside code (say, a program that prints the tag) is just code. Returns -1 if there's none.
 */
function thinkStart(src: string): number {
  let offset = 0;
  let fence: string | null = null;
  for (const line of src.split('\n')) {
    const marker = FENCE.exec(line)?.[1];
    if (fence) {
      if (line.trim().startsWith(fence) && line.trim().replace(/[`~]/g, '') === '') fence = null;
    } else if (marker) {
      fence = marker;
    } else if (line.trimStart().startsWith('<think>')) {
      return offset + line.indexOf('<think>');
    }
    offset += line.length + 1;
  }
  return -1;
}

function parseBlocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      const body: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const l = lines[i] ?? '';
        if (l.trim().startsWith(marker) && l.trim().replace(/[`~]/g, '') === '') {
          closed = true;
          i++;
          break;
        }
        body.push(l);
        i++;
      }
      out.push({ t: 'code', lang: fence[2] ?? '', v: body.join('\n'), open: !closed });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      out.push({ t: 'h', level: h[1]?.length ?? 1, c: parseInline(h[2] ?? '') });
      i++;
      continue;
    }
    if (HR.test(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? '')) {
        body.push(QUOTE.exec(lines[i] ?? '')?.[1] ?? '');
        i++;
      }
      out.push({ t: 'quote', c: parseBlocks(body) });
      continue;
    }
    const ordered = OL.exec(line);
    if (ordered || UL.test(line)) {
      const re = ordered ? OL : UL;
      const items: string[] = [];
      while (i < lines.length) {
        const l = lines[i] ?? '';
        const m = re.exec(l);
        if (m) {
          items.push((ordered ? m[2] : m[1]) ?? '');
        } else if (l.trim() && /^\s{2,}/.test(l) && items.length) {
          // A continuation line (or nested item) indented under the previous item.
          items[items.length - 1] += `\n${l.trim()}`;
        } else if (!l.trim() && re.test(lines[i + 1] ?? '')) {
          // A blank line between items of the same list.
        } else {
          break;
        }
        i++;
      }
      out.push({
        t: 'list',
        ordered: !!ordered,
        start: ordered ? Number(ordered[1]) : 1,
        items: items.map((s) => parseInline(s)),
      });
      continue;
    }
    if (line.includes('|') && TABLE_SEP.test(lines[i + 1] ?? '')) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1] ?? '').map((c) => {
        const l = c.startsWith(':');
        const r = c.endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
      });
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        rows.push(splitRow(lines[i] ?? '').map((c) => parseInline(c)));
        i++;
      }
      out.push({ t: 'table', head: head.map((c) => parseInline(c)), rows, align });
      continue;
    }
    // Paragraph: runs until a blank line or the start of another block.
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i] ?? '';
      if (!l.trim() || FENCE.test(l) || HEADING.test(l) || QUOTE.test(l) || UL.test(l) || OL.test(l) || HR.test(l)) {
        break;
      }
      if (para.length && l.includes('|') && TABLE_SEP.test(lines[i + 1] ?? '')) break;
      para.push(l);
      i++;
    }
    if (!para.length) {
      // A line no rule claimed (shouldn't happen); keep it as text rather than loop forever.
      para.push(line);
      i++;
    }
    out.push({ t: 'p', c: parseInline(para.join('\n')) });
  }
  return out;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

// Link destinations may contain balanced parentheses, as in https://en.wikipedia.org/wiki/Foo_(bar).
const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|~~(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([\s\S]*?[^\s*])\*|(?<![\w])_(?=\S)([\s\S]*?\S)_(?![\w])|\[([^\]\n]+)\]\(\s*(https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\s*\)|(https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))*(?:[^\s<>().,;:!?'"]|\([^\s<>()]*\)))|\n/g;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ t: 'text', v: src.slice(last, idx) });
    last = idx + m[0].length;
    if (m[1]) out.push({ t: 'code', v: (m[2] ?? '').trim() || (m[2] ?? '') });
    else if (m[3] !== undefined) out.push({ t: 'strong', c: parseInline(m[3]) });
    else if (m[4] !== undefined) out.push({ t: 'strong', c: parseInline(m[4]) });
    else if (m[5] !== undefined) out.push({ t: 'del', c: parseInline(m[5]) });
    else if (m[6] !== undefined) out.push({ t: 'em', c: parseInline(m[6]) });
    else if (m[7] !== undefined) out.push({ t: 'em', c: parseInline(m[7]) });
    else if (m[8] !== undefined && m[9]) out.push({ t: 'link', href: m[9], c: parseInline(m[8]) });
    else if (m[10]) out.push({ t: 'link', href: m[10], c: [{ t: 'text', v: m[10] }] });
    else out.push({ t: 'br' });
  }
  if (last < src.length) out.push({ t: 'text', v: src.slice(last) });
  return out;
}
