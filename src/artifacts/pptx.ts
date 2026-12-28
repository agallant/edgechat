/**
 * Slides as PowerPoint (.pptx): each slide's title, bullets and text, and its speaker notes, as
 * real editable text rather than pictures of slides. Marp's styling doesn't carry over; the
 * layout is PowerPoint's plain 16:9. pptxgenjs is loaded only when exporting. It lays out the
 * slides, titles and notes; each slide's body text is written here, as list paragraphs that
 * pptxgenjs can't express (numbers hung in the margin, line breaks inside an item).
 */
import type { Token } from 'markdown-it';
import { engine } from '../ui/artifacts/marp';

/** What an item's first block carries in the margin: a bullet, or its own number. */
export interface PptMark {
  ordered: boolean;
  /** A numbered item's own number. */
  number?: number;
}

export type PptBlock =
  /** A list item's first line: its mark hangs in the margin at `level`, its text beside it. */
  | ({ kind: 'bullet'; text: string; level: number } & PptMark)
  /** Text; `level` above 0 continues a list item at that depth, lined up with its text. */
  | { kind: 'text'; text: string; level: number }
  /** Code, at `level` as text is; with `item` when it starts a list item, which then carries the mark. */
  | { kind: 'code'; text: string; level: number; item?: PptMark };

export interface PptSlide {
  title: string;
  /** A title slide (`class: lead`): centred. */
  lead: boolean;
  blocks: PptBlock[];
  notes: string;
}

/** The text of inline tokens, without Markdown marks; an image gives its alt text, from its own parsed tokens. */
function flatten(children: Token[] | null): string {
  return (children ?? [])
    .map((c) =>
      c.type === 'text' || c.type === 'code_inline' ? c.content : c.type === 'image' ? flatten(c.children) : c.type === 'softbreak' ? ' ' : c.type === 'hardbreak' ? '\n' : '',
    )
    .join('');
}

/** The text of an inline token, without Markdown marks. */
function inlineText(t: Token | undefined): string {
  if (!t) return '';
  // A hard break stays a line break; other runs of space close up as they do on the slide.
  // An image keeps its alt text, so a slide with only a picture isn't left blank.
  return flatten(t.children)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .trim();
}

interface ListState {
  ordered: boolean;
  /** The next item's number, for numbered lists. */
  next: number;
  /** The current item's number. */
  number: number;
  /** Whether the current item's first block (which carries its bullet or number) is still to come. */
  pending: boolean;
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
      lists.push({ ordered: t.type === 'ordered_list_open', next: Number.isFinite(start) ? start : 1, number: 0, pending: false });
    } else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') lists.pop();
    else if (t.type === 'list_item_open') {
      // Numbered per item, whatever the item starts with.
      const list = lists.at(-1);
      if (list) {
        list.number = list.next++;
        list.pending = true;
      }
    } else if (t.type === 'heading_open') {
      const text = inlineText(tokens[i + 1]);
      if (!slide.title && !lists.length && (t.tag === 'h1' || t.tag === 'h2')) slide.title = text;
      else if (text) push(slide, text);
    } else if (t.type === 'inline' && (tokens[i - 1]?.type === 'marpit_header_open' || tokens[i - 1]?.type === 'marpit_footer_open')) {
      // The deck's header and footer, as text on the slide.
      const text = inlineText(t);
      if (text) slide.blocks.push({ kind: 'text', text, level: 0 });
    } else if (t.type === 'tr_open') row = [];
    else if (t.type === 'tr_close') {
      // A row is text like a paragraph's: a table that starts a list item carries the item's mark.
      if (row?.some(Boolean)) push(slide, row.join(' | '));
      row = null;
    } else if (t.type === 'inline' && row && (tokens[i - 1]?.type === 'th_open' || tokens[i - 1]?.type === 'td_open')) row.push(inlineText(t));
    else if (t.type === 'inline' && tokens[i - 1]?.type === 'paragraph_open') {
      const text = inlineText(t);
      if (text) push(slide, text);
    } else if (t.type === 'fence' || t.type === 'code_block') {
      // Code keeps its own formatting; an item that starts with it carries the item's mark.
      const text = t.content.replace(/\n$/, '');
      const list = lists.at(-1);
      if (list?.pending) {
        list.pending = false;
        slide.blocks.push({ kind: 'code', text, level: lists.length - 1, item: mark(list) });
      } else slide.blocks.push({ kind: 'code', text, level: lists.length });
    }
  }
  return slides;

  /** Text from a paragraph or heading: an item's first block gets its bullet or number, later ones sit under it. */
  function push(slide: PptSlide, text: string): void {
    const list = lists.at(-1);
    if (!list) slide.blocks.push({ kind: 'text', text, level: 0 });
    else if (list.pending) {
      list.pending = false;
      slide.blocks.push({ kind: 'bullet', text, level: lists.length - 1, ...mark(list) });
    } else slide.blocks.push({ kind: 'text', text, level: lists.length });
  }
}

function mark(list: ListState): PptMark {
  return list.ordered ? { ordered: true, number: list.number } : { ordered: false };
}

/** One list level's indent, in EMU: half an inch, or more when a slide's numbers need it. */
const STEP = 457200;
const EMU_PER_PT = 12700;

/**
 * The indent for a slide's lists: wide enough for its widest number (`1000.`) to hang in the
 * margin, measured generously (a digit is at most 0.56em in the common sans fonts, a period
 * 0.28em, at the body's 20pt) with room for a gap before the text.
 */
export function listStep(blocks: PptBlock[]): number {
  let digits = 0;
  for (const b of blocks) {
    const item = b.kind === 'bullet' ? b : b.kind === 'code' ? b.item : undefined;
    if (item?.ordered) digits = Math.max(digits, String(item.number ?? 1).length);
  }
  const pt = digits * 0.56 * 20 + 0.28 * 20 + 8;
  return Math.max(STEP, Math.ceil(pt) * EMU_PER_PT);
}
const BODY_SIZE = 2000;
const CODE_SIZE = 1400;

function xmlText(s: string): string {
  // Characters XML can't hold are dropped; the rest are escaped.
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function run(text: string, code: boolean): string {
  const props = code ? `<a:rPr lang="en-US" sz="${CODE_SIZE}" dirty="0"><a:latin typeface="Courier New"/><a:cs typeface="Courier New"/></a:rPr>` : `<a:rPr lang="en-US" sz="${BODY_SIZE}" dirty="0"/>`;
  return `<a:r>${props}<a:t>${xmlText(text)}</a:t></a:r>`;
}

/**
 * A block as one DrawingML paragraph. A list item's mark hangs in the margin: a bullet, or its
 * number written out (exact in every app: PowerPoint's own numbering can't start at 0, and apps
 * continue it differently), followed by a tab to the item's text. The item's wrapped lines, its
 * hard line breaks and its continuation paragraphs all line up with that text.
 */
export function paragraphXml(b: PptBlock, centred = false, step = STEP): string {
  const code = b.kind === 'code';
  const item: PptMark | undefined = b.kind === 'bullet' ? b : b.kind === 'code' ? b.item : undefined;
  // An item's text sits one step in from its level; a continuation at `level` lines up with it.
  const marL = item ? step * (b.level + 1) : step * b.level;
  const algn = centred ? ' algn="ctr"' : '';
  let pPr: string;
  let lead = '';
  if (!item) pPr = `<a:pPr marL="${marL}" indent="0"${algn}><a:buNone/></a:pPr>`;
  else if (!item.ordered) pPr = `<a:pPr marL="${marL}" indent="-${step}"${algn}><a:buFont typeface="Arial"/><a:buChar char="&#x2022;"/></a:pPr>`;
  else {
    pPr = `<a:pPr marL="${marL}" indent="-${step}"${algn}><a:buNone/><a:tabLst><a:tab pos="${marL}" algn="l"/></a:tabLst></a:pPr>`;
    lead = run(`${item.number ?? 1}.\t`, false);
  }
  const lines = b.text.split('\n').map((line) => run(line, code));
  return `<a:p>${pPr}${lead}${lines.join('<a:br/>')}</a:p>`;
}

/**
 * A slide's body is a text box pptxgenjs writes with this name and a blank paragraph; the body's
 * own paragraphs then take that paragraph's place. The box is found by its name, an attribute,
 * which no slide text can make (pptxgenjs escapes quotes in text), so titles and notes are
 * written exactly as they are.
 */
const bodyName = (n: number) => `EdgeChat body ${n}`;

/** The deck as a .pptx file. */
export async function toPptx(title: string, deck: string): Promise<Blob> {
  const [{ default: PptxGenJS }, { default: JSZip }] = await Promise.all([import('pptxgenjs'), import('jszip')]);
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_16x9';
  pres.title = title;
  const bodies: string[] = [];
  for (const s of deckOutline(deck)) {
    const slide = pres.addSlide();
    const step = listStep(s.blocks);
    if (s.blocks.length) bodies.push(s.blocks.map((b) => paragraphXml(b, s.lead, step)).join(''));
    const body = s.blocks.length ? { objectName: bodyName(bodies.length - 1) } : null;
    if (s.lead) {
      if (s.title) slide.addText(s.title, { x: 0.5, y: 1.6, w: 9, h: 1.2, fontSize: 40, bold: true, align: 'center', valign: 'middle' });
      if (body) slide.addText(' ', { ...body, x: 0.75, y: 2.9, w: 8.5, h: 2, fontSize: 20, align: 'center', valign: 'top' });
    } else {
      if (s.title) slide.addText(s.title, { x: 0.5, y: 0.3, w: 9, h: 0.9, fontSize: 30, bold: true, valign: 'middle' });
      if (body) slide.addText(' ', { ...body, x: 0.5, y: s.title ? 1.3 : 0.5, w: 9, h: s.title ? 4 : 4.8, fontSize: 20, valign: 'top' });
    }
    if (s.notes) slide.addNotes(s.notes);
  }
  const zip = await JSZip.loadAsync((await pres.write({ outputType: 'arraybuffer' })) as ArrayBuffer);
  for (const name of Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))) {
    const xml = await zip.file(name)!.async('string');
    // In each named body box, the paragraphs after the list style give way to the body's own.
    const next = xml.replace(/<p:sp>(?:(?!<\/p:sp>).)*?<\/p:sp>/gs, (shape) => {
      const n = /<p:cNvPr id="\d+" name="EdgeChat body (\d+)"/.exec(shape)?.[1];
      const paragraphs = n === undefined ? undefined : bodies[Number(n)];
      return paragraphs === undefined ? shape : shape.replace(/(<a:lstStyle\/>).*(<\/p:txBody>)/s, (_, open: string, close: string) => open + paragraphs + close);
    });
    if (next !== xml) zip.file(name, next);
  }
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}
