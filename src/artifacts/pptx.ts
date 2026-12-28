/**
 * Slides as PowerPoint (.pptx): each slide's title, bullets and text, and its speaker notes, as
 * real editable text rather than pictures of slides. Marp's styling doesn't carry over; the
 * layout is PowerPoint's plain 16:9. pptxgenjs is loaded only when exporting.
 */
import type { Token } from 'markdown-it';
import { engine } from '../ui/artifacts/marp';

export type PptBlock =
  | {
      kind: 'bullet';
      text: string;
      level: number;
      ordered: boolean;
      /** On the first item of a numbered list: the number it starts at. */
      startAt?: number;
    }
  /** Text, indented by `level` when it continues a list item. */
  | { kind: 'text'; text: string; level: number }
  | { kind: 'code'; text: string };

export interface PptSlide {
  title: string;
  /** A title slide (`class: lead`): centred. */
  lead: boolean;
  blocks: PptBlock[];
  notes: string;
}

/** The text of an inline token, without Markdown marks. */
function inlineText(t: Token | undefined): string {
  if (!t) return '';
  return (t.children ?? [])
    .map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : c.type === 'softbreak' || c.type === 'hardbreak' ? ' ' : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ListState {
  ordered: boolean;
  /** The next item's number, for numbered lists. */
  next: number;
  /** Items seen so far in this list. */
  items: number;
  /** Whether the current item already has its bulleted paragraph. */
  started: boolean;
}

/**
 * Each slide as Marpit reads it for the app's own slides: the same slide breaks (`---`, and
 * `headingDivider`), directives (`class: lead`, in any YAML form) and speaker notes.
 */
export function deckOutline(deck: string): PptSlide[] {
  const marpit = engine();
  const notes = marpit.render(deck).comments.map((c) => c.join('\n\n'));
  const tokens = marpit.markdown.parse(deck, {});
  const slides: PptSlide[] = [];
  let slide: PptSlide | null = null;
  const lists: ListState[] = [];
  let row: string[] | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === 'marpit_slide_open') {
      const directives = (t.meta as { marpitDirectives?: { class?: unknown } } | null)?.marpitDirectives;
      const cls = typeof directives?.class === 'string' ? directives.class : '';
      slide = { title: '', lead: cls.split(/\s+/).includes('lead'), blocks: [], notes: notes[slides.length] ?? '' };
      slides.push(slide);
      lists.length = 0;
      continue;
    }
    if (!slide) continue;
    if (t.type === 'marpit_slide_close') slide = null;
    else if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') {
      const start = Number(t.attrGet('start') ?? 1);
      lists.push({ ordered: t.type === 'ordered_list_open', next: Number.isFinite(start) ? start : 1, items: 0, started: false });
    } else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') lists.pop();
    else if (t.type === 'list_item_open') {
      const list = lists.at(-1);
      if (list) list.started = false;
    } else if (t.type === 'heading_open') {
      const text = inlineText(tokens[i + 1]);
      if (!slide.title && !lists.length && (t.tag === 'h1' || t.tag === 'h2')) slide.title = text;
      else if (text) slide.blocks.push({ kind: 'text', text, level: lists.length });
    } else if (t.type === 'tr_open') row = [];
    else if (t.type === 'tr_close') {
      if (row?.some(Boolean)) slide.blocks.push({ kind: 'text', text: row.join(' | '), level: lists.length });
      row = null;
    } else if (t.type === 'inline' && row && (tokens[i - 1]?.type === 'th_open' || tokens[i - 1]?.type === 'td_open')) row.push(inlineText(t));
    else if (t.type === 'inline' && tokens[i - 1]?.type === 'paragraph_open') {
      const text = inlineText(t);
      if (!text) continue;
      const list = lists.at(-1);
      if (list && !list.started) {
        // The item's first paragraph carries its bullet or number.
        list.started = true;
        const block: PptBlock = { kind: 'bullet', text, level: lists.length - 1, ordered: list.ordered };
        if (list.ordered && list.items === 0) block.startAt = list.next;
        list.items++;
        list.next++;
        slide.blocks.push(block);
      } else slide.blocks.push({ kind: 'text', text, level: lists.length });
    } else if (t.type === 'fence' || t.type === 'code_block') slide.blocks.push({ kind: 'code', text: t.content.replace(/\n$/, '') });
  }
  return slides;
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
        bullet: b.kind === 'bullet' ? (b.ordered ? { type: 'number' as const, ...(b.startAt ? { startAt: b.startAt } : {}) } : true) : false,
        indentLevel: b.kind === 'code' ? 0 : b.level,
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
