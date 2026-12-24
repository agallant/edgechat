/**
 * Slides as PowerPoint (.pptx): each slide's title, bullets and text, and its speaker notes, as
 * real editable text rather than pictures of slides. Marp's styling doesn't carry over; the
 * layout is PowerPoint's plain 16:9. pptxgenjs is loaded only when exporting.
 */
import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';
import { splitSlides } from './slides';

export type PptBlock = { kind: 'bullet'; text: string; level: number; ordered: boolean } | { kind: 'text'; text: string } | { kind: 'code'; text: string };

export interface PptSlide {
  title: string;
  /** A title slide (`<!-- _class: lead -->`): centred. */
  lead: boolean;
  blocks: PptBlock[];
  notes: string;
}

/** Marp directives, which are settings, not speaker notes. */
const DIRECTIVE = /^\s*_?(?:class|paginate|header|footer|theme|backgroundColor|backgroundImage|backgroundPosition|backgroundRepeat|backgroundSize|color|style|size|headingDivider|marp|math|title|description|author|image|keywords|url|lang)\s*:/;

const md = new MarkdownIt({ html: false });

/** The text of an inline token, without Markdown marks. */
function inlineText(t: Token | undefined): string {
  if (!t) return '';
  return (t.children ?? [])
    .map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : c.type === 'softbreak' || c.type === 'hardbreak' ? ' ' : c.type === 'image' ? '' : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export function deckOutline(deck: string): PptSlide[] {
  return splitSlides(deck).map((raw) => {
    const notes: string[] = [];
    let lead = false;
    const body = raw.replace(/<!--([\s\S]*?)(?:-->|$)/g, (_, c: string) => {
      const text = c.trim();
      if (DIRECTIVE.test(text)) {
        if (/^\s*_?class\s*:\s*.*\blead\b/m.test(text)) lead = true;
      } else if (text) notes.push(text);
      return '';
    });
    const tokens = md.parse(body, {});
    let title = '';
    const blocks: PptBlock[] = [];
    const lists: boolean[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') lists.push(t.type === 'ordered_list_open');
      else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') lists.pop();
      else if (t.type === 'heading_open') {
        const text = inlineText(tokens[i + 1]);
        if (!title && (t.tag === 'h1' || t.tag === 'h2')) title = text;
        else if (text) blocks.push({ kind: 'text', text });
      } else if (t.type === 'inline' && tokens[i - 1]?.type === 'paragraph_open') {
        const text = inlineText(t);
        if (!text) continue;
        if (lists.length) blocks.push({ kind: 'bullet', text, level: lists.length - 1, ordered: lists.at(-1)! });
        else blocks.push({ kind: 'text', text });
      } else if (t.type === 'fence' || t.type === 'code_block') blocks.push({ kind: 'code', text: t.content.replace(/\n$/, '') });
    }
    return { title, lead, blocks, notes: notes.join('\n\n') };
  });
}

/** The deck as a .pptx file. */
export async function toPptx(title: string, deck: string): Promise<Blob> {
  const { default: PptxGenJS } = await import('pptxgenjs');
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_16x9';
  pres.title = title;
  for (const s of deckOutline(deck)) {
    const slide = pres.addSlide();
    const body = s.blocks.map((b, i) => ({
      text: b.text,
      options: {
        bullet: b.kind === 'bullet' ? (b.ordered ? { type: 'number' as const } : true) : false,
        indentLevel: b.kind === 'bullet' ? b.level : 0,
        fontFace: b.kind === 'code' ? 'Courier New' : undefined,
        fontSize: b.kind === 'code' ? 14 : undefined,
        breakLine: i < s.blocks.length - 1,
      },
    }));
    if (s.lead) {
      if (s.title) slide.addText(s.title, { x: 0.5, y: 1.6, w: 9, h: 1.2, fontSize: 40, bold: true, align: 'center', valign: 'middle' });
      if (body.length) slide.addText(body, { x: 0.75, y: 2.9, w: 8.5, h: 2, fontSize: 20, align: 'center', valign: 'top' });
    } else {
      if (s.title) slide.addText(s.title, { x: 0.5, y: 0.3, w: 9, h: 0.9, fontSize: 30, bold: true, valign: 'middle' });
      if (body.length) slide.addText(body, { x: 0.5, y: s.title ? 1.3 : 0.5, w: 9, h: s.title ? 4 : 4.8, fontSize: 20, valign: 'top' });
    }
    if (s.notes) slide.addNotes(s.notes);
  }
  return (await pres.write({ outputType: 'blob' })) as Blob;
}
