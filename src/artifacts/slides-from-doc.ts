/**
 * Slides from a document, built by code. Loaded only when asked for: it needs a full Markdown
 * parser.
 */
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { FRONT_MATTER, oneLine, stripComments } from './slides';

// With HTML on, a comment is its own token, so it can be dropped without touching code blocks.
const md = new MarkdownIt({ html: true });

const MAX_BULLETS = 6;
const MAX_BULLET_CHARS = 140;
const MAX_CODE_LINES = 12;

/** The first sentence of a paragraph, kept short enough for a bullet. */
export function firstSentence(text: string): string {
  const t = oneLine(text);
  const m = /^.+?[.!?…](?=\s|$)/.exec(t);
  const s = m ? m[0] : t;
  return s.length > MAX_BULLET_CHARS ? `${s.slice(0, MAX_BULLET_CHARS - 1).replace(/\s+\S*$/, '')}…` : s;
}

interface Section {
  heading: string;
  bullets: string[];
  blocks: string[];
}

/** The Markdown source of tokens[i..j) (block tokens carry line maps). */
function source(lines: string[], open: Token): string {
  const [a, b] = open.map ?? [0, 0];
  return lines.slice(a, b).join('\n').trimEnd();
}

/** Inline Markdown of an inline token, with links and emphasis kept but line breaks flattened. */
function inlineText(t: Token | undefined): string {
  return oneLine(stripComments(t?.content ?? ''));
}

/**
 * Slides from a document, built by code, not the model: a title slide, then one slide per
 * section heading (levels 1 and 2), each with up to six bullets taken from its lists (top level)
 * and the first sentence of each paragraph, plus short code blocks, tables and images. Rules and
 * HTML comments in the document are dropped, since in Marp they'd split slides or set directives;
 * code blocks are copied as they are, since Marp reads no directives there.
 */
export function docToSlides(title: string, markdown: string): string {
  const lines = markdown.split('\n');
  const tokens = md.parse(markdown, {});
  const intro: Section = { heading: '', bullets: [], blocks: [] };
  const sections: Section[] = [];
  let cur = intro;
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') depth++;
    if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') depth--;
    if (t.type === 'heading_open') {
      const text = inlineText(tokens[i + 1]);
      if (t.tag === 'h1' || t.tag === 'h2') {
        cur = { heading: text, bullets: [], blocks: [] };
        sections.push(cur);
      } else if (text) {
        cur.bullets.push(`**${text}**`);
      }
      i += 2;
      continue;
    }
    if (t.type === 'paragraph_open') {
      const inline = tokens[i + 1];
      const image = inline?.children?.length === 1 && inline.children[0]?.type === 'image';
      if (image) cur.blocks.push(stripComments(source(lines, t)));
      else if (depth === 1) {
        // The first paragraph of a top-level list item.
        if (tokens[i - 1]?.type === 'list_item_open') cur.bullets.push(firstSentence(inlineText(inline)));
      } else if (depth === 0) {
        const s = firstSentence(inlineText(inline));
        if (s) cur.bullets.push(s);
      }
      i += 2;
      continue;
    }
    if (t.type === 'html_block') {
      // Comments are dropped; other raw HTML counts as text, as the document shows it.
      const text = firstSentence(stripComments(t.content));
      if (depth === 0 && text) cur.bullets.push(text);
      continue;
    }
    if (depth === 0 && (t.type === 'fence' || t.type === 'code_block')) {
      if (t.content.split('\n').length - 1 <= MAX_CODE_LINES) cur.blocks.push(source(lines, t));
      continue;
    }
    if (depth === 0 && t.type === 'table_open') {
      const block = stripComments(source(lines, t));
      if (block.split('\n').length <= 8) cur.blocks.push(block);
    }
  }

  const slides: string[] = [];
  const subtitle = intro.bullets[0];
  slides.push(`<!-- _class: lead -->\n\n# ${oneLine(title) || 'Title'}${subtitle ? `\n\n${subtitle}` : ''}`);
  const introRest = { ...intro, bullets: intro.bullets.slice(1) };
  for (const s of [introRest, ...sections]) {
    if (!s.heading && !s.bullets.length && !s.blocks.length) continue;
    const parts: string[] = [];
    if (s.heading) parts.push(`## ${s.heading}`);
    const bullets = s.bullets.filter(Boolean).slice(0, MAX_BULLETS);
    if (bullets.length) parts.push(bullets.map((b) => `- ${b}`).join('\n'));
    // At most one big block per slide keeps it readable; the rest go on slides of their own.
    const [first, ...more] = s.blocks;
    if (first) parts.push(first);
    slides.push(parts.join('\n\n'));
    for (const b of more) slides.push(`${s.heading ? `## ${s.heading} (cont.)\n\n` : ''}${b}`);
  }
  if (slides.length === 1) slides.push('## First point\n\n- ');
  return `${FRONT_MATTER}\n${slides.join('\n\n---\n\n')}\n`;
}
