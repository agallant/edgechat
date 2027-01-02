/**
 * Word files (.docx) opened as documents: headings, paragraphs, bold, italic, struck and code
 * text, links, bulleted and numbered lists (nested), quotes, code, tables and pictures become the
 * Markdown the document editor reads. Layout that Markdown has no words for (fonts, colours,
 * columns, headers and footers, comments) is left behind. Tracked insertions are kept and
 * deletions left out, as Word shows the file with changes accepted. Pure apart from unzipping,
 * so it's tested without a browser; loaded only when a Word file is opened.
 */
import JSZip from 'jszip';
import { MAX_CONTENT } from './store';
import { attr, kid, kids, local, parseXml, type XmlElement } from './xml';

/** A Word file's parts, as text, and its pictures by path inside the zip. */
export interface DocxSource {
  document: string;
  styles?: string;
  numbering?: string;
  rels?: string;
  core?: string;
  media?: Map<string, Uint8Array>;
}

export interface DocxMarkdown {
  markdown: string;
  /** The file's own title (from its properties), or ''. */
  title: string;
  /** The first heading's text, at whatever level, or ''. */
  heading: string;
  /** Pictures written as their alt text: not PNG, JPEG or GIF, or past the size budget. */
  droppedImages: number;
  /** Equations with structure (fractions, scripts, roots…) written as an [equation] placeholder. */
  droppedEquations: number;
  /** Symbol-font characters with no known Unicode match, written as a [symbol] placeholder. */
  droppedSymbols: number;
  /** Footnote and endnote references: the notes themselves aren't brought in. */
  droppedNotes: number;
}

/** Math elements that give an equation structure plain text can't show. */
const MATH_STRUCTURE = new Set(['f', 'sSup', 'sSub', 'sSubSup', 'sPre', 'rad', 'nary', 'd', 'm', 'eqArr', 'func', 'limLow', 'limUpp', 'acc', 'bar', 'box', 'borderBox', 'groupChr', 'phant']);

/** The most picture data one import embeds, before base64; the rest become their alt text. */
export const IMAGE_BUDGET = 3_000_000;

const MONO = /^(?:consolas|courier(?: new)?|menlo|monaco|lucida console|source code pro|fira (?:code|mono)|jetbrains mono|sf mono|cascadia (?:code|mono)|dejavu sans mono|liberation mono|ubuntu mono|roboto mono|andale mono)$/i;

interface Style {
  name: string;
  basedOn?: string;
  outline?: number;
  numId?: string;
  ilvl?: number;
  bold?: boolean;
  italic?: boolean;
  mono?: boolean;
}

/** A Word on/off property (`<w:b/>`, `<w:b w:val="0"/>`): on, off, or not set. */
function toggle(el: XmlElement | undefined): boolean | undefined {
  if (!el) return undefined;
  const v = attr(el, 'val');
  return !(v === '0' || v === 'false' || v === 'off' || v === 'none');
}

function readStyles(xml: string | undefined): Map<string, Style> {
  const out = new Map<string, Style>();
  const root = xml ? parseXml(xml) : null;
  for (const s of kids(root, 'style')) {
    const id = attr(s, 'styleId');
    if (!id) continue;
    const pPr = kid(s, 'pPr');
    const rPr = kid(s, 'rPr');
    const numPr = kid(pPr, 'numPr');
    const outline = attr(kid(pPr, 'outlineLvl'), 'val');
    const font = attr(kid(rPr, 'rFonts'), 'ascii') ?? attr(kid(rPr, 'rFonts'), 'hAnsi');
    out.set(id, {
      name: attr(kid(s, 'name'), 'val') ?? id,
      basedOn: attr(kid(s, 'basedOn'), 'val'),
      outline: outline !== undefined ? Number(outline) : undefined,
      numId: attr(kid(numPr, 'numId'), 'val'),
      ilvl: attr(kid(numPr, 'ilvl'), 'val') !== undefined ? Number(attr(kid(numPr, 'ilvl'), 'val')) : undefined,
      bold: toggle(kid(rPr, 'b')),
      italic: toggle(kid(rPr, 'i')),
      mono: font ? MONO.test(font) : undefined,
    });
  }
  return out;
}

/** A style and the ones it's based on, nearest first (at most 10, so a loop can't hang). */
function chain(styles: Map<string, Style>, id: string | undefined): Style[] {
  const out: Style[] = [];
  const seen = new Set<string>();
  while (id && !seen.has(id) && out.length < 10) {
    seen.add(id);
    const s = styles.get(id);
    if (!s) break;
    out.push(s);
    id = s.basedOn;
  }
  return out;
}

/** The first value a style chain sets for a property. */
function inherit<K extends keyof Style>(c: Style[], key: K): Style[K] | undefined {
  for (const s of c) if (s[key] !== undefined) return s[key];
  return undefined;
}

/** A list's start number: an explicit 0 stays 0; missing or unreadable gives `fallback`. */
function startNumber(v: string | undefined, fallback: number): number {
  const n = v === undefined || v.trim() === '' ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** The largest of some numbers (0 for none), without spreading them into arguments. */
function maxOf(values: Iterable<number>): number {
  let max = 0;
  for (const v of values) if (v > max) max = v;
  return max;
}

interface NumLevel {
  ordered: boolean;
  start: number;
}

/** Numbering: each list's levels, bulleted or numbered, with their start numbers. */
function readNumbering(xml: string | undefined): Map<string, NumLevel[]> {
  const out = new Map<string, NumLevel[]>();
  const root = xml ? parseXml(xml) : null;
  const abstracts = new Map<string, NumLevel[]>();
  const levelsOf = (el: XmlElement | undefined): NumLevel[] => {
    const levels: NumLevel[] = [];
    for (const l of kids(el, 'lvl')) {
      const i = Number(attr(l, 'ilvl') ?? 0);
      if (!(i >= 0 && i < 9)) continue;
      const fmt = attr(kid(l, 'numFmt'), 'val') ?? 'decimal';
      levels[i] = { ordered: fmt !== 'bullet' && fmt !== 'none', start: startNumber(attr(kid(l, 'start'), 'val'), 1) };
    }
    return levels;
  };
  for (const a of kids(root, 'abstractNum')) abstracts.set(attr(a, 'abstractNumId') ?? '', levelsOf(a));
  for (const n of kids(root, 'num')) {
    const id = attr(n, 'numId');
    if (!id) continue;
    const levels = [...(abstracts.get(attr(kid(n, 'abstractNumId'), 'val') ?? '') ?? [])];
    for (const o of kids(n, 'lvlOverride')) {
      const i = Number(attr(o, 'ilvl') ?? -1);
      if (!(i >= 0 && i < 9)) continue;
      const inner = kid(o, 'lvl');
      if (inner) levels[i] = levelsOf({ ...o, children: [inner] })[i] ?? levels[i]!;
      const start = attr(kid(o, 'startOverride'), 'val');
      if (start !== undefined && levels[i]) levels[i] = { ...levels[i]!, start: startNumber(start, levels[i]!.start) };
    }
    out.set(id, levels);
  }
  return out;
}

function readRels(xml: string | undefined): Map<string, { target: string; external: boolean }> {
  const out = new Map<string, { target: string; external: boolean }>();
  const root = xml ? parseXml(xml) : null;
  for (const r of kids(root, 'Relationship')) {
    const id = attr(r, 'Id');
    const target = attr(r, 'Target');
    if (id && target !== undefined) out.set(id, { target, external: attr(r, 'TargetMode') === 'External' });
  }
  return out;
}

/** A piece of text with its formatting, before it's written as Markdown. */
interface Seg {
  text: string;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  href: string | null;
  /** Already Markdown (a picture or a line break): written as it is. */
  raw?: boolean;
}

const SAFE_LINK = /^(?:https?:|mailto:)/i;

/** Text escaped so Markdown shows it as written: marks, brackets and angle brackets (and pipes, in a table cell). */
export function escapeMarkdown(s: string, cell = false): string {
  return s.replace(cell ? /[\\`*[\]<>~|]/g : /[\\`*[\]<>~]/g, '\\$&').replace(/&(?=#?\w+;)/g, '\\&').replace(/(^|[^\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (m) => m.replace('_', '\\_'));
}

/** Code text in backticks: a run longer than any inside it, padded when it starts or ends with one. */
function codeSpan(s: string, cell = false): string {
  // A backslash right before a pipe can't be written as code in a table cell that every GFM
  // parser reads back the same (the editor's splits the cell there), so it's escaped text instead.
  if (cell && /\\\|/.test(s)) return escapeMarkdown(s.replace(/\r?\n/g, ' '), true);
  // In a table cell a pipe ends the cell even inside code: GFM reads `\|` there as the pipe itself.
  // Backslashes stay single: GFM turns only `\|` back into `|`, and code shows every other one.
  if (cell) s = s.split('|').join('\\|');
  // Markdown shows a line break in code as a space: writing it as one keeps the line's
  // indent out of reach of the pass that drops spaces at a line start.
  s = s.replace(/\r?\n/g, ' ');
  const longest = maxOf(Array.from(s.matchAll(/`+/g), (m) => m[0].length));
  const ticks = '`'.repeat(longest + 1);
  // Markdown takes one space off each end when both have one, so those ends get one more.
  const pad = s.startsWith('`') || s.endsWith('`') || (s.startsWith(' ') && s.endsWith(' ')) ? ' ' : '';
  return `${ticks}${pad}${s}${pad}${ticks}`;
}

/** An address as a Markdown link target: whitespace and pipes as UTF-8 escapes, parentheses too. */
function linkTarget(href: string): string {
  // Backslashes and ampersands are escaped for Markdown, so an escape or a character reference
  // in the address is read as written.
  return href
    .replace(/[\\&]/g, '\\$&')
    .replace(/[|\s]/gu, (c) => encodeURIComponent(c))
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

/** Segments as Markdown: neighbours with the same formatting joined, marks kept off edge spaces. */
function writeSegs(segs: Seg[], cell = false): string {
  const merged: Seg[] = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    if (last && !last.raw && !s.raw && last.bold === s.bold && last.italic === s.italic && last.strike === s.strike && last.code === s.code && last.href === s.href) last.text += s.text;
    else if (s.text) merged.push({ ...s });
  }
  // Links span their segments: group neighbours with the same target.
  let out = '';
  let i = 0;
  while (i < merged.length) {
    const href = merged[i]!.href;
    let j = i;
    let inner = '';
    while (j < merged.length && merged[j]!.href === href) inner += formatSeg(merged[j++]!, cell);
    out += href && inner.trim() ? `[${inner}](${linkTarget(href)})` : inner;
    i = j;
  }
  return out;
}

function formatSeg(s: Seg, cell: boolean): string {
  if (s.raw) return s.text;
  if (s.code) return s.text.trim() ? codeSpan(s.text, cell) : s.text;
  const lead = /^\s*/.exec(s.text)![0];
  const rest = s.text.slice(lead.length);
  const trail = rest.slice(rest.trimEnd().length); // a /\s*$/ search would be quadratic
  const core = s.text.slice(lead.length, s.text.length - trail.length);
  if (!core) return s.text;
  let t = escapeMarkdown(core, cell);
  if (s.strike) t = `~~${t}~~`;
  if (s.italic) t = `*${t}*`;
  if (s.bold) t = `**${t}**`;
  return lead + t + trail;
}

type Block =
  | { kind: 'p' | 'quote'; text: string }
  | { kind: 'h'; level: number; text: string; plain: string }
  | { kind: 'code'; text: string }
  | { kind: 'li'; level: number; ordered: boolean; number: number; list: string; text: string }
  | { kind: 'hr' }
  | { kind: 'table'; rows: string[][] };

/** Reads a Word document's body into Markdown. */
export function docxToMarkdown(src: DocxSource): DocxMarkdown {
  const styles = readStyles(src.styles);
  const numbering = readNumbering(src.numbering);
  const rels = readRels(src.rels);
  const doc = parseXml(src.document);
  const body = kid(doc, 'body');
  let imageBytes = 0;
  // The picture data written so far: each use of a picture writes it out again.
  let imageChars = 0;
  let droppedImages = 0;
  let droppedEquations = 0;
  let droppedSymbols = 0;
  let droppedNotes = 0;
  /** Text boxes met in the paragraph being read: their content follows it as blocks. */
  let pendingBoxes: XmlElement[] = [];
  const imageCache = new Map<string, string | null>();

  const picture = (drawing: XmlElement): string => {
    const docPr = outside(drawing, 'docPr', 'txbxContent')[0];
    const alt = (attr(docPr, 'descr') || attr(docPr, 'title') || '').replace(/\s+/g, ' ').trim();
    // A picture inside a text box is the box's, read with its content, not this drawing's.
    const blip = outside(drawing, 'blip', 'txbxContent')[0];
    const id = attr(blip, 'embed');
    const rel = id ? rels.get(id) : undefined;
    let url: string | null = null;
    if (rel && !rel.external) {
      const path = partPath(rel.target);
      if (imageCache.has(path)) url = imageCache.get(path)!;
      else {
        const data = src.media?.get(path);
        const type = /\.(png|jpe?g|gif)$/i.exec(path)?.[1]?.toLowerCase();
        if (data && type && imageBytes + data.length <= IMAGE_BUDGET) {
          imageBytes += data.length;
          url = `data:image/${type === 'jpg' ? 'jpeg' : type};base64,${base64(data)}`;
        }
        imageCache.set(path, url);
      }
    }
    // Pipes are escaped too: the picture may sit in a table cell, and `\|` reads as `|` anywhere.
    if (url) {
      imageChars += url.length;
      if (imageChars > MAX_CONTENT) throw new TooLong();
      return `![${escapeMarkdown(alt, true).replace(/\n/g, ' ')}](${url})`;
    }
    droppedImages++;
    return alt ? `[${escapeMarkdown(alt, true)}]` : '';
  };

  /**
   * A paragraph's runs (and links, insertions, fields) as segments. `open` is the complex fields
   * left open by the story's earlier paragraphs: a link's shown text can run on into the next one.
   */
  const segments = (p: XmlElement, baseBold: boolean, baseItalic: boolean, baseMono: boolean, open: OpenFields = newFields()): Seg[] => {
    const out: Seg[] = [];
    const fields = open.frames;
    const fieldHref = () => fields[fields.length - 1]?.href ?? null;
    const walk = (el: XmlElement, href: string | null) => {
      for (const c of kids(el)) {
        const name = local(c.name);
        if (name === 'r') run(c, href);
        else if (name === 'hyperlink') {
          const rel = rels.get(attr(c, 'id') ?? '');
          // Word may keep the part after `#` apart, as the link's anchor.
          const anchor = attr(c, 'anchor');
          const full = rel?.external ? rel.target.trim() + (anchor && !rel.target.includes('#') ? `#${anchor}` : '') : '';
          const target = full && SAFE_LINK.test(full) ? full : null;
          walk(c, target);
        } else if (name === 'fldSimple') {
          walk(c, fieldLink(attr(c, 'instr') ?? '') ?? href);
        } else if (name === 'ins' || name === 'smartTag' || name === 'customXml' || name === 'sdtContent' || name === 'sdt' || name === 'moveTo' || name === 'dir' || name === 'bdo') walk(c, href);
        else if (name === 'oMathPara') walk(c, href);
        else if (name === 'oMath') {
          // Like a run, an equation inside a field's instructions doesn't show.
          if (open.reading) continue;
          // A plain run of math keeps its text, as code; one with structure gets a placeholder.
          // Tracked deletions aren't part of the equation: skip them for both text and structure.
          let plain = true;
          let deleted = false;
          let text = '';
          const stack: XmlElement[] = [];
          pushReversed(stack, kids(c));
          while (stack.length) {
            const e = stack.pop()!;
            const n = local(e.name);
            if (n === 'del' || n === 'moveFrom') {
              deleted = true;
              continue;
            }
            if (MATH_STRUCTURE.has(n)) plain = false;
            if (n === 't') text += textOf(e);
            else pushReversed(stack, kids(e));
          }
          const base = { raw: false, bold: baseBold, italic: false, strike: false, href: href ?? fieldHref() };
          // An equation whose every part was deleted is gone, like any other deleted text, even if
          // its (now empty) structure is still there. A live structure with no text (an integral
          // sign with empty slots) still gets the placeholder.
          if (!text.trim() && (deleted || plain)) continue;
          if (plain) out.push({ ...base, text, code: true });
          else {
            droppedEquations++;
            out.push({ ...base, text: '[equation]', code: false });
          }
        }
        // del, moveFrom, bookmarks, comments and proofing marks are left out.
      }
    };
    const run = (r: XmlElement, href: string | null) => {
      const rPr = kid(r, 'rPr');
      const rc = chain(styles, attr(kid(rPr, 'rStyle'), 'val'));
      const font = attr(kid(rPr, 'rFonts'), 'ascii') ?? attr(kid(rPr, 'rFonts'), 'hAnsi');
      const seg = (text: string, raw = false): Seg => ({
        text,
        raw,
        bold: toggle(kid(rPr, 'b')) ?? inherit(rc, 'bold') ?? baseBold,
        italic: toggle(kid(rPr, 'i')) ?? inherit(rc, 'italic') ?? baseItalic,
        strike: !!(toggle(kid(rPr, 'strike')) || toggle(kid(rPr, 'dstrike'))),
        code: font ? MONO.test(font) : (inherit(rc, 'mono') ?? baseMono),
        // The field's link is looked up as each piece is made: an end marker can share a run with
        // the text after it.
        href: href ?? fieldHref(),
      });
      for (const c of runChildren(r)) {
        const name = local(c.name);
        if (name === 'fldChar') {
          const type = attr(c, 'fldCharType');
          const top = fields[fields.length - 1];
          if (type === 'begin') {
            fields.push({ instr: '', reading: true, href: fieldHref() });
            open.reading++;
          } else if (type === 'separate' && top?.reading) {
            top.reading = false;
            open.reading--;
            const link = fieldLink(top.instr);
            if (link) top.href = link;
          } else if (type === 'end' && top) {
            fields.pop();
            if (top.reading) open.reading--;
          }
        } else if (name === 'instrText') {
          const top = fields[fields.length - 1];
          if (top?.reading) top.instr += textOf(c);
        } else if (open.reading) {
          // Nothing shows while a field's instructions are being read.
        } else if (name === 't') out.push(seg(textOf(c)));
        else if (name === 'tab' || name === 'ptab') out.push(seg(' '));
        else if (name === 'br' || name === 'cr') {
          if (attr(c, 'type') !== 'page' && attr(c, 'type') !== 'column') out.push(seg('\\\n', true));
        } else if (name === 'noBreakHyphen') out.push(seg('-'));
        else if (name === 'sym') {
          const ch = symbolChar(attr(c, 'font'), attr(c, 'char'));
          if (ch) out.push(seg(ch));
          else {
            droppedSymbols++;
            out.push(seg('[symbol]'));
          }
        } else if (name === 'footnoteReference' || name === 'endnoteReference') droppedNotes++;
        else if (name === 'softHyphen') continue;
        else if (name === 'drawing' || name === 'pict' || name === 'object') {
          // A text box (or a shape with text) is text, not a picture: it follows the paragraph.
          const boxes = outermost(c, 'txbxContent');
          for (const box of boxes) pendingBoxes.push(box);
          const md = name === 'drawing' && (!boxes.length || outside(c, 'blip', 'txbxContent').length) ? picture(c) : '';
          if (md) out.push(seg(md, true));
        }
      }
    };
    walk(p, null);
    // Instructions don't run on past their paragraph: a field whose instructions never ended
    // (with any field inside it) is dropped, so it can't hide the text after it.
    // Only those frames are popped: the finished ones below them aren't looked at again.
    while (open.reading) if (fields.pop()!.reading) open.reading--;
    return out;
  };

  // A paragraph style's own bold or italic (a heading's, a quote's) is the style, not emphasis.
  const paragraphSegs = (p: XmlElement, c: Style[], open?: OpenFields): Seg[] => segments(p, false, false, !!inherit(c, 'mono'), open);
  /** The fields left open in the story being read (the body, or a text box). A table cell's paragraphs don't share it. */
  let story = newFields();
  const segsText = (segs: Seg[], cell = false): string => trimBreaks(writeSegs(segs, cell));

  /** Numbering counters, per list and level: a level restarts when a shallower item comes. */
  const counters = new Map<string, number[]>();

  const blocks: Block[] = [];
  /** A paragraph, then the content of any text boxes anchored in it. */
  let boxDepth = 0;
  const paragraph = (p: XmlElement) => {
    paragraphBlock(p);
    const boxes = pendingBoxes.splice(0);
    // A box in a box in a box… is read a few levels down, not until the stack runs out.
    if (boxDepth >= 4) return;
    boxDepth++;
    const outer = story;
    for (const box of boxes) {
      story = newFields();
      walkBody(box);
    }
    story = outer;
    boxDepth--;
  };
  const paragraphBlock = (p: XmlElement) => {
    const pPr = kid(p, 'pPr');
    const c = chain(styles, attr(kid(pPr, 'pStyle'), 'val'));
    const names = c.map((s) => s.name.toLowerCase());
    const numPr = kid(pPr, 'numPr');
    const numId = attr(kid(numPr, 'numId'), 'val') ?? inherit(c, 'numId');
    // "List Bullet 2" and the like are a level deeper, when nothing says otherwise.
    const styleLevel = names.map((n) => Number(/^list (?:bullet|number|continue|paragraph)\s*(\d)$/.exec(n)?.[1] ?? 0)).find((n) => n > 1);
    const ilvl = Math.min(8, Math.max(0, Number(attr(kid(numPr, 'ilvl'), 'val') ?? inherit(c, 'ilvl') ?? (styleLevel ? styleLevel - 1 : 0)) || 0));
    const outlineRaw = attr(kid(pPr, 'outlineLvl'), 'val');
    const outline = outlineRaw !== undefined ? Number(outlineRaw) : inherit(c, 'outline');
    const headingName = names.map((n) => (n === 'title' ? 1 : Number(/^heading\s*(\d)$/.exec(n)?.[1] ?? 0))).find((n) => n > 0);
    const level = headingName ?? (outline !== undefined && outline >= 0 && outline < 6 ? outline + 1 : 0);
    const segs = paragraphSegs(p, c, story);
    const text = segsText(segs);
    const border = kid(kid(pPr, 'pBdr'), 'bottom');

    if (!text.trim()) {
      if (border && attr(border, 'val') !== 'none' && attr(border, 'val') !== 'nil') blocks.push({ kind: 'hr' });
      return;
    }
    if (level) {
      const plain = segs.map((s) => (s.raw ? ' ' : s.text)).join('').replace(/\s+/g, ' ').trim();
      return void blocks.push({ kind: 'h', level: Math.min(6, level), text: text.replace(/\\\n/g, ' '), plain });
    }
    const levels = numId && numId !== '0' ? numbering.get(numId) : undefined;
    if (levels) {
      const lv = levels[ilvl] ?? { ordered: false, start: 1 };
      const count = counters.get(numId!) ?? [];
      count.length = ilvl + 1;
      count[ilvl] = count[ilvl] === undefined ? lv.start : count[ilvl]! + 1;
      counters.set(numId!, count);
      return void blocks.push({ kind: 'li', level: ilvl, ordered: lv.ordered, number: count[ilvl]!, list: numId!, text });
    }
    if (names.some((n) => /quot/.test(n))) return void blocks.push({ kind: 'quote', text });
    const allMono = segs.some((s) => s.code && s.text.trim()) && segs.every((s) => s.code || s.text === '\\\n' || !s.text.trim());
    if (names.some((n) => /^(?:code|source code|html preformatted|plain text|preformatted)/.test(n)) || allMono) {
      return void blocks.push({ kind: 'code', text: segs.map((s) => (s.raw ? (s.text === '\\\n' ? '\n' : '') : s.text)).join('') });
    }
    blocks.push({ kind: 'p', text });
  };

  /** Children named `name`, looking through content controls and custom XML as walkBody does. */
  const unwrap = (el: XmlElement, name: string): XmlElement[] =>
    kids(el).flatMap((c) => {
      const n = local(c.name);
      if (n === name) return [c];
      if (n === 'sdt') {
        const content = kid(c, 'sdtContent');
        return content ? unwrap(content, name) : [];
      }
      return n === 'customXml' ? unwrap(c, name) : [];
    });

  /**
   * A cell's paragraphs as text, nested tables and text boxes included. Only one copy of
   * alternate content is read (as runChildren picks it), so a text box isn't there twice.
   */
  const cellTexts = (el: XmlElement | undefined): string[] => {
    const out: string[] = [];
    // Each element goes with the fields open in its story: the cell's, a nested table cell's own,
    // or a text box's own, so a link's text can run on from one of its paragraphs to the next.
    const stack: XmlElement[] = [];
    const stories: OpenFields[] = [];
    const push = (children: XmlElement[], story: OpenFields) => {
      for (let k = children.length - 1; k >= 0; k--) {
        stack.push(children[k]!);
        stories.push(story);
      }
    };
    push(kids(el), newFields());
    while (stack.length) {
      const c = stack.pop()!;
      const story = stories.pop()!;
      const name = local(c.name);
      if (name === 'AlternateContent') push(kids(chosen(c)), story);
      // A nested table's deleted rows are gone too, as in a top-level table.
      else if (name === 'tr' && kid(kid(c, 'trPr'), 'del')) continue;
      else if (name === 'tc' && kid(kid(c, 'tcPr'), 'cellDel')) continue;
      else if (name === 'tc') push(kids(c), newFields());
      else if (name === 'p') {
        const outer = pendingBoxes;
        pendingBoxes = [];
        out.push(segsText(paragraphSegs(c, chain(styles, attr(kid(kid(c, 'pPr'), 'pStyle'), 'val')), story), true));
        // The paragraph's text boxes come next, in order, each its own story.
        for (let k = pendingBoxes.length - 1; k >= 0; k--) push(kids(pendingBoxes[k]!), newFields());
        pendingBoxes = outer;
      } else push(kids(c), story);
    }
    return out;
  };

  const tableRows = (tbl: XmlElement): string[][] =>
    // A row deleted with tracked changes is gone once they're accepted.
    unwrap(tbl, 'tr')
      .filter((tr) => !kid(kid(tr, 'trPr'), 'del'))
      .map((tr, ri) => {
      const cells: string[] = [];
      for (const tc of unwrap(tr, 'tc')) {
        const tcPr = kid(tc, 'tcPr');
        // So is a cell deleted with tracked changes (a deleted column marks each of its cells).
        if (kid(tcPr, 'cellDel')) continue;
        const merged = kid(tcPr, 'vMerge');
        const continued = merged && attr(merged, 'val') !== 'restart';
        const text = continued ? '' : cellTexts(tc).filter((t) => t.trim()).join(' ').replace(/\\\n/g, ' ');
        // A header row is bold anyway: bold over a whole header cell is dropped.
        cells.push(ri === 0 && /^\*\*[^*]+\*\*$/.test(text) ? text.slice(2, -2) : text);
        const span = Number(attr(kid(tcPr, 'gridSpan'), 'val') ?? 1);
        for (let k = 1; k < Math.min(span, 64); k++) cells.push('');
      }
      return cells;
    });

  const walkBody = (el: XmlElement | undefined) => {
    for (const c of kids(el)) {
      const name = local(c.name);
      if (name === 'p') paragraph(c);
      else if (name === 'tbl') blocks.push({ kind: 'table', rows: tableRows(c) });
      else if (name === 'sdt') walkBody(kid(c, 'sdtContent'));
      else if (name === 'customXml' || name === 'ins' || name === 'moveTo') walkBody(c);
    }
  };
  walkBody(body);

  const core = src.core ? parseXml(src.core) : null;
  const title = (kids(core, 'title')[0] ? textOf(kids(core, 'title')[0]!) : '').replace(/\s+/g, ' ').trim();
  // The first heading's text, at any level, as Word shows it.
  const head = blocks.find((b) => b.kind === 'h');
  const heading = head && head.kind === 'h' ? head.plain : '';
  return { markdown: writeBlocks(blocks), title, heading, droppedImages, droppedEquations, droppedSymbols, droppedNotes };
}

/** Blocks as Markdown: list items on neighbouring lines, everything else a blank line apart. */
function writeBlocks(all: Block[]): string {
  // Neighbouring code paragraphs are one block.
  const blocks: Block[] = [];
  for (const b of all) {
    const last = blocks[blocks.length - 1];
    if (b.kind === 'code' && last?.kind === 'code') last.text += `\n${b.text}`;
    else blocks.push(b.kind === 'code' ? { ...b } : b);
  }
  const out: string[] = [];
  // The width of each open list level's marker, so a nested item lines up under its parent's text.
  let widths: number[] = [];
  let prev: Block['kind'] | null = null;
  // The list the last top-level item belonged to: a different list starts after a blank line,
  // so a list that doesn't start at 1 isn't read as more of the item before it.
  let topList: { list: string; ordered: boolean } | null = null;
  // A blank line doesn't end a list, so a list right after another one gets the other marker
  // (`)` for `.`, `*` for `-`), which does.
  let alt = false;
  let prevLevel = -1;
  let length = 0;
  for (const b of blocks) {
    if (b.kind !== 'li') {
      widths = [];
      topList = null;
      alt = false;
    }
    const sameList = b.kind === 'li' && prev === 'li' && !(b.level === 0 && topList && (topList.list !== b.list || topList.ordered !== b.ordered));
    if (b.kind === 'li' && b.level === 0) {
      // Only a list of the same kind needs it: a bulleted one ends a numbered one by itself.
      // The list keeps its marker for all its items; only a new list changes it.
      if (!sameList) alt = prev === 'li' && topList?.ordered === b.ordered ? !alt : false;
      topList = { list: b.list, ordered: b.ordered };
    }
    // A numbered list that doesn't start at 1 can only start after a blank line.
    const startsDeeper = b.kind === 'li' && prev === 'li' && b.level > prevLevel && b.ordered && b.number !== 1;
    const sep = out.length === 0 ? '' : sameList && !startsDeeper ? '\n' : '\n\n';
    let text: string;
    switch (b.kind) {
      case 'h':
        // A run of #s at the end after a space would read as the heading's closing marks.
        text = `${'#'.repeat(b.level)} ${b.text.trim().replace(/(^|[ \t])(#+)$/, '$1\\$2')}`;
        break;
      case 'p':
        text = startSafe(b.text);
        break;
      case 'quote':
        text = startSafe(b.text)
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n');
        break;
      case 'hr':
        text = '---';
        break;
      case 'code': {
        const f = fenceFor(b.text);
        text = `${f}\n${b.text}\n${f}`;
        break;
      }
      case 'li': {
        // A level with no item of its own above this one (a list that starts deeper) counts as 2.
        const indent = Array.from({ length: b.level }, (_, k) => widths[k] ?? 2).reduce((x, w) => x + w, 0);
        const marker = b.ordered ? `${b.number}${alt && b.level === 0 ? ')' : '.'}` : alt && b.level === 0 ? '*' : '-';
        widths = widths.slice(0, b.level);
        widths[b.level] = marker.length + 1;
        const pad = ' '.repeat(indent);
        // A box at the start (as the Word export writes a task) is a task again.
        const lines = startSafe(b.text.replace(/^\u2611 /, '[x] ').replace(/^\u2610 /, '[ ] ')).split('\n');
        text = `${pad}${marker} ${lines[0]}${lines
          .slice(1)
          .map((l) => `\n${pad}${' '.repeat(marker.length + 1)}${l}`)
          .join('')}`;
        break;
      }
      case 'table': {
        const cols = Math.max(1, maxOf(b.rows.map((r) => r.length)));
        // Every row is padded to the widest, so a sparse table can grow far past its file.
        if (length + (b.rows.length + 1) * (cols * 3 + 2) + 1 > MAX_CONTENT) throw new TooLong();
        const row = (r: string[]) => `| ${Array.from({ length: cols }, (_, k) => r[k] || ' ').join(' | ')} |`;
        const [head = [], ...rest] = b.rows;
        text = [row(head), `|${' --- |'.repeat(cols)}`, ...rest.map(row)].join('\n');
        break;
      }
    }
    out.push(sep + text);
    length += sep.length + text.length;
    // One more for the newline that ends the document.
    if (length + 1 > MAX_CONTENT) throw new TooLong();
    prev = b.kind;
    if (b.kind === 'li') prevLevel = b.level;
    else prevLevel = -1;
  }
  return out.join('') + (out.length ? '\n' : '');
}

/**
 * A paragraph that would read as Markdown syntax at a line start (`# `, `- `, `1. `, `> `) kept as
 * text. Leading spaces go first: Markdown shows none of them, and four would make a code block.
 */
function startSafe(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const l = line.replace(/^[ \t]+/, '');
      const num = /^(\d{1,9})([.)])(?=\s|$)/.exec(l);
      if (num) return `${num[1]}\\${l.slice(num[1]!.length)}`;
      if (/^(?:#{1,6}(?:\s|$)|[-+](?:\s|$)|>|=+\s*$|-+\s*$)/.test(l)) return `\\${l}`;
      // A line like `:--- | ---:` would make the line above a table header.
      return /^[\s|:-]+$/.test(l) && l.includes('-') ? `\\${l}` : l;
    })
    .join('\n');
}

function fenceFor(code: string): string {
  const longest = maxOf(Array.from(code.matchAll(/^ {0,3}(`{3,})/gm), (m) => m[1]!.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The text inside an element (its text nodes, joined). */
/**
 * A run's children, with `mc:AlternateContent` opened up: the choice when it holds a picture we
 * can show, else the fallback (Word writes some emoji as a newer symbol element with the plain
 * character as the fallback).
 */
function runChildren(el: XmlElement | undefined): XmlElement[] {
  // With a stack, not recursion: alternate content can be nested deep enough to overflow it.
  const out: XmlElement[] = [];
  const stack = kids(el).reverse();
  while (stack.length) {
    const c = stack.pop()!;
    if (local(c.name) === 'AlternateContent') pushReversed(stack, kids(chosen(c)));
    else out.push(c);
  }
  return out;
}

/**
 * Push children onto a traversal stack so they pop in document order. One at a time: spreading an
 * element's children into push() overflows the stack when there are very many of them.
 */
function pushReversed(stack: XmlElement[], children: XmlElement[]): void {
  for (let k = children.length - 1; k >= 0; k--) stack.push(children[k]!);
}

// Characters from Word's Symbol font, by code: ASCII letters stand for Greek ones.
const SYMBOL_GREEK = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ';
const SYMBOL_GREEK_LOWER = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
const SYMBOL_OTHER: Record<number, string> = {
  0x22: '∀', 0x24: '∃', 0x27: '∋', 0x2a: '∗', 0x2d: '−', 0x40: '≅', 0x5c: '∴', 0x5e: '⊥', 0x7e: '∼',
  0xa2: '′', 0xa3: '≤', 0xa5: '∞', 0xab: '↔', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓',
  0xb0: '°', 0xb1: '±', 0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂', 0xb7: '•',
  0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈', 0xbc: '…', 0xc6: '∅', 0xc7: '∩', 0xc8: '∪',
  0xc9: '⊃', 0xcc: '⊂', 0xce: '∈', 0xcf: '∉', 0xd0: '∠', 0xd1: '∇', 0xd5: '∏', 0xd6: '√',
  0xd7: '⋅', 0xd8: '¬', 0xd9: '∧', 0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xde: '⇒', 0xe5: '∑', 0xf2: '∫',
};
const WINGDINGS: Record<number, string> = {
  0x4a: '☺', 0x4c: '☹', 0x6c: '●', 0x6e: '■', 0x71: '❑', 0x75: '◆', 0xa7: '▪', 0xa8: '◻', 0xd8: '➢',
  0xe7: '←', 0xe8: '→', 0xe9: '↑', 0xea: '↓', 0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑',
};

/** The Unicode character a `w:sym` shows, or null when its font's code has no known match. */
function symbolChar(font: string | null | undefined, hex: string | null | undefined): string | null {
  const raw = hex && /^[0-9a-f]{1,4}$/i.test(hex) ? parseInt(hex, 16) : NaN;
  if (!Number.isFinite(raw)) return null;
  // Symbol fonts put their characters in the private-use range F000–F0FF.
  const code = raw >= 0xf000 && raw <= 0xf0ff ? raw - 0xf000 : raw;
  const f = (font ?? '').trim().toLowerCase();
  if (f === 'symbol') {
    if (code >= 0x41 && code <= 0x5a) return SYMBOL_GREEK[code - 0x41]!;
    if (code >= 0x61 && code <= 0x7a) return SYMBOL_GREEK_LOWER[code - 0x61]!;
    if (SYMBOL_OTHER[code]) return SYMBOL_OTHER[code]!;
    // Only the codes the Symbol encoding shares with ASCII (the others differ, such as 60, a radical extender).
    const ch = code < 0x80 ? String.fromCharCode(code) : '';
    return ch && /^[ !#%&()+,./0-9:;<=>?[\]_{|}]$/.test(ch) ? ch : null;
  }
  if (f.startsWith('wingdings')) return f === 'wingdings' ? (WINGDINGS[code] ?? null) : null;
  // Any other font: the code is the character itself, unless it's in the private-use range.
  return raw >= 0x20 && !(raw >= 0xe000 && raw <= 0xf8ff) ? String.fromCodePoint(raw) : null;
}

/** A HYPERLINK field's address, with the fragment its `\\l` switch names; null when it isn't a safe link. */
function fieldLink(instr: string): string | null {
  const m = /HYPERLINK\s+"([^"]+)"/.exec(instr);
  if (!m) return null;
  const fragment = /\\l\s+"([^"]+)"/.exec(instr)?.[1];
  const url = m[1]! + (fragment && !m[1]!.includes('#') ? `#${fragment}` : '');
  return SAFE_LINK.test(url) ? url : null;
}

/** Text without the line breaks (`\\` and a newline) at its start and end, in one pass each way. */
function trimBreaks(s: string): string {
  let start = 0;
  let end = s.length;
  while (start + 1 < end && s[start] === '\\' && s[start + 1] === '\n') start += 2;
  while (end - 2 >= start && s[end - 2] === '\\' && s[end - 1] === '\n') end -= 2;
  return s.slice(start, end);
}

/** Complex fields open at a point in a story, innermost last, and how many still read their instructions. */
type OpenFields = { frames: { instr: string; reading: boolean; href: string | null }[]; reading: number };
const newFields = (): OpenFields => ({ frames: [], reading: 0 });

/** The one copy of alternate content that's read: a choice with a picture, else the fallback. */
function chosen(alt: XmlElement): XmlElement | undefined {
  return kids(alt, 'Choice').find((ch) => kid(ch, 'drawing')) ?? kid(alt, 'Fallback');
}

/** The relationship ids of the pictures a document shows, leaving out tracked deletions (deleted rows too). */
function usedPictures(root: XmlElement | null): Set<string> {
  const out = new Set<string>();
  const stack: XmlElement[] = root ? [root] : [];
  while (stack.length) {
    const e = stack.pop()!;
    const n = local(e.name);
    if (n === 'del' || n === 'moveFrom') continue;
    if (n === 'AlternateContent') {
      // Only the copy the converter reads (see chosen).
      const ch = chosen(e);
      if (ch) stack.push(ch);
      continue;
    }
    if ((n === 'tr' && kid(kid(e, 'trPr'), 'del')) || (n === 'tc' && kid(kid(e, 'tcPr'), 'cellDel'))) continue;
    if (n === 'drawing' || n === 'pict' || n === 'object') {
      // The converter shows a drawing's first picture outside its text boxes (see picture), and
      // no picture for the others; their text boxes are read as text, pictures and all.
      const blip = n === 'drawing' ? outside(e, 'blip', 'txbxContent')[0] : undefined;
      const id = blip && attr(blip, 'embed');
      if (id) out.add(id);
      pushReversed(stack, outermost(e, 'txbxContent'));
      continue;
    }
    pushReversed(stack, kids(e));
  }
  return out;
}

/** Descendants named `name` that aren't inside an element named `skip` (or another match). */
function outside(el: XmlElement, name: string, skip: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack = kids(el).reverse();
  while (stack.length) {
    const c = stack.pop()!;
    const n = local(c.name);
    if (n === name) out.push(c);
    else if (n !== skip) pushReversed(stack, kids(c));
  }
  return out;
}

/** Descendants with a local name, but not those inside another match (a box in a box). */
function outermost(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack = kids(el).reverse();
  while (stack.length) {
    const c = stack.pop()!;
    if (local(c.name) === name) out.push(c);
    else pushReversed(stack, kids(c));
  }
  return out;
}

function textOf(el: XmlElement): string {
  return el.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
}

/** A relationship target as a path in the zip: relative to `word/`, or from the root with a leading `/`. */
function partPath(target: string): string {
  const parts: string[] = [];
  for (const seg of (target.startsWith('/') ? target : `word/${target}`).split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function base64(data: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The most one XML part of a Word file may unpack to: a small zip can't balloon past this. */
export const PART_LIMIT = 64_000_000;

/** Pictures unpacked in all before the rest are left as their descriptions, rejected ones counted too. */
export const MEDIA_LIMIT = 4 * IMAGE_BUDGET;

/**
 * A zip entry's bytes, or null once it unpacks past `limit` (read in pieces, and stopped there),
 * with how many bytes were unpacked either way.
 */
export function readCapped(f: JSZip.JSZipObject, limit: number): Promise<{ data: Uint8Array | null; read: number }> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let done = false;
    // JSZip's internalStream is public at run time but missing from its types.
    const stream = (f as unknown as { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > limit) {
          done = true;
          stream.pause();
          resolve({ data: null, read: size });
        } else chunks.push(chunk);
      })
      .on('error', (e) => {
        if (done) return;
        done = true;
        reject(e);
      })
      .on('end', () => {
        if (done) return;
        done = true;
        const out = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        resolve({ data: out, read: size });
      })
      .resume();
  });
}

const TOO_LARGE = 'That file is too large to open as a document here.';
const TOO_DEEP = 'That file nests its content too deeply to open as a document here.';

/** Thrown once a conversion's Markdown would pass MAX_CONTENT, before the string is built. */
export class TooLong extends Error {}

/** What to make from a Word file: a document's title and Markdown. Throws when it isn't one, or is too large. */
export async function docxImport(fileName: string, data: ArrayBuffer | Uint8Array): Promise<{ title: string; content: string; droppedImages: number; droppedEquations: number; droppedSymbols: number; droppedNotes: number }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('That file isn’t a Word document this can read.');
  }
  const read = async (name: string): Promise<string | undefined> => {
    const f = zip.file(name);
    if (!f) return undefined;
    const { data: bytes } = await readCapped(f, PART_LIMIT);
    if (!bytes) throw new Error(TOO_LARGE);
    // A part may be UTF-16, which its byte-order mark says (the decoder drops the mark).
    const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(bom).decode(bytes);
  };
  const document = await read('word/document.xml');
  if (!document) throw new Error('That file isn’t a Word document this can read.');
  const rels = await read('word/_rels/document.xml.rels');
  // Only pictures the document points at are unpacked, in the order its relationships list them.
  // One past the budget on its own can never be embedded, so it's stopped there; and every byte
  // unpacked, kept or not, counts toward MEDIA_LIMIT (the rest show as their descriptions).
  const media = new Map<string, Uint8Array>();
  const tried = new Set<string>();
  let unpacked = 0;
  // A relationship no live picture uses (none at all, or only a deleted one) is skipped, so it
  // can't spend the budget.
  let used: Set<string>;
  try {
    const root = parseXml(document);
    // Without a body it isn't a document (or not one this reads): say so, not an empty document.
    if (!kid(root, 'body')) throw new Error('That file isn’t a Word document this can read.');
    used = usedPictures(root);
  } catch (e) {
    if (e instanceof RangeError) throw new Error(TOO_DEEP, { cause: e });
    throw e;
  }
  for (const [id, { target, external }] of readRels(rels)) {
    if (external || !used.has(id) || unpacked >= MEDIA_LIMIT) continue;
    const path = partPath(target);
    const f = zip.file(path);
    if (!f || tried.has(path) || !/\.(?:png|jpe?g|gif)$/i.test(path)) continue;
    tried.add(path);
    const { data, read: n } = await readCapped(f, Math.min(IMAGE_BUDGET, MEDIA_LIMIT - unpacked));
    unpacked += n;
    if (data) media.set(path, data);
  }
  const src: DocxSource = {
    document,
    styles: await read('word/styles.xml'),
    numbering: await read('word/numbering.xml'),
    rels,
    core: await read('docProps/core.xml'),
    media,
  };
  const convert = (from: DocxSource) => {
    try {
      return docxToMarkdown(from);
    } catch (e) {
      if (e instanceof TooLong) return null;
      // Elements nested deeper than the converter can follow: no partial document.
      if (e instanceof RangeError) throw new Error(TOO_DEEP, { cause: e });
      throw e;
    }
  };
  // Too large with its pictures: try again with them as alt text.
  const result = convert(src) ?? convert({ ...src, media: new Map() });
  if (!result) throw new Error(TOO_LARGE);
  const named = fileName.replace(/\.[^.]+$/, '').trim();
  const title = (result.title || result.heading || named || 'Imported document').slice(0, 200);
  const { markdown, droppedImages, droppedEquations, droppedSymbols, droppedNotes } = result;
  return { title, content: markdown, droppedImages, droppedEquations, droppedSymbols, droppedNotes };
}
