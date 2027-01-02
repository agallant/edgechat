/**
 * Documents as Word (.docx): headings, paragraphs, bold, italic, struck and code text, links,
 * bulleted, numbered and task lists (nested), quotes, code blocks, rules, tables and embedded
 * pictures, as real Word styles so the file stays editable. The Markdown is read with markdown-it
 * (tables and strikethrough, as the editor's GFM writes them) and written as WordprocessingML by
 * hand, then zipped with JSZip, which the app already has. Loaded only when exporting.
 */
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';
import { safeHref } from './export';


/** A token's attribute as text, or null. */
const attr = (t: Token, name: string): string | null => {
  const v = t.attrGet(name);
  return v === null || v === undefined ? null : String(v);
};

const md = new MarkdownIt({ html: false, linkify: false, breaks: false });

/** Text made safe for XML: escaped, and without the control characters XML 1.0 doesn't allow. */
export function xmlText(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex -- exactly the characters XML can't hold
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      // A lone half of a surrogate pair isn't a character either.
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  );
}

/** A picture to put in the package. */
export interface DocxImage {
  /** The file name under word/media. */
  name: string;
  data: Uint8Array;
  type: 'png' | 'jpeg' | 'gif';
}

/** What a document becomes: the body XML and what it refers to. */
export interface DocxParts {
  body: string;
  /** Hyperlink targets, in order: relationship ids are `rLink1`, `rLink2`, … */
  links: string[];
  images: DocxImage[];
  /** Numbered lists, each with its start number: numbering ids 2, 3, … (1 is the bullets). */
  ordered: { start: number; level: number }[];
}

interface Run {
  bold: number;
  italic: number;
  strike: number;
  link: number | null;
}

const MONO = 'Consolas';
const CODE_FILL = 'F2F2F2';
const EMU_PER_PX = 9525;
/** The widest a picture is placed: 6 inches, the text width of a Letter or A4 page with 1" margins. */
const MAX_WIDTH_EMU = 6 * 914400;
/** Just under the 9 inches between the page's top and bottom margins: Word never splits a picture. */
const MAX_HEIGHT_EMU = 8.5 * 914400;

/** A picture's size in pixels from its header, or null when it can't be read. */
export function imageSize(data: Uint8Array, type: DocxImage['type']): { w: number; h: number } | null {
  const u32 = (i: number) => ((data[i]! << 24) | (data[i + 1]! << 16) | (data[i + 2]! << 8) | data[i + 3]!) >>> 0;
  const u16 = (i: number) => (data[i]! << 8) | data[i + 1]!;
  if (type === 'png') return data.length >= 24 ? { w: u32(16), h: u32(20) } : null;
  if (type === 'gif') return data.length >= 10 ? { w: data[6]! | (data[7]! << 8), h: data[8]! | (data[9]! << 8) } : null;
  // JPEG: walk the segments to a start-of-frame marker.
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) return null;
    // Any number of 0xFF fill bytes may come before a marker.
    while (data[i + 1] === 0xff && i + 10 < data.length) i++;
    const marker = data[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { w: u16(i + 7), h: u16(i + 5) };
    i += 2 + u16(i + 2);
  }
  return null;
}

/** A data URL's picture, when it's one Word shows (PNG, JPEG or GIF). */
function dataImage(src: string): { data: Uint8Array; type: DocxImage['type'] } | null {
  const m = /^data:image\/(png|jpe?g|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src.trim());
  if (!m) return null;
  try {
    const bin = atob(m[2]!.replace(/\s+/g, ''));
    const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const kind = m[1]!.toLowerCase();
    return { data, type: kind === 'gif' ? 'gif' : kind === 'png' ? 'png' : 'jpeg' };
  } catch {
    return null;
  }
}

/** Markdown as the parts of a Word document. Pure, so it's tested without building a zip. */
export function docxParts(markdown: string): DocxParts {
  const tokens = md.parse(markdown, {});
  const links: string[] = [];
  const images: DocxImage[] = [];
  const ordered: DocxParts['ordered'] = [];
  const out: string[] = [];

  // Where we are: the lists around us, each with its numbering id and whether its current item
  // has had its mark yet; quotes; and table state.
  const lists: { num: number; fresh: boolean }[] = [];
  const top = () => lists[lists.length - 1];
  let quote = 0;
  let heading = 0;
  // A table being read: its rows, each a header flag and its cells' XML; and the open cell.
  let table: { rows: { head: boolean; cells: string[] }[]; cell: { head: boolean; align: string | null } | null; indent: number } | null = null;

  const linkIds = new Map<string, number>();
  const linkId = (href: string): number => {
    let id = linkIds.get(href);
    if (id === undefined) {
      links.push(href);
      id = links.length;
      linkIds.set(href, id);
    }
    return id;
  };

  const runProps = (r: Run, code = false): string => {
    // A run has one character style: code in a link keeps the link's, with the code look added directly.
    const linkedCode = code && r.link !== null;
    const p = [
      r.link !== null ? '<w:rStyle w:val="Hyperlink"/>' : code ? '<w:rStyle w:val="CodeChar"/>' : '',
      linkedCode ? `<w:rFonts w:ascii="${MONO}" w:hAnsi="${MONO}" w:cs="${MONO}"/>` : '',
      r.bold ? '<w:b/>' : '',
      r.italic ? '<w:i/>' : '',
      r.strike ? '<w:strike/>' : '',
      linkedCode ? `<w:shd w:val="clear" w:color="auto" w:fill="${CODE_FILL}"/>` : '',
    ].join('');
    return p ? `<w:rPr>${p}</w:rPr>` : '';
  };
  const textRun = (text: string, r: Run, code = false): string =>
    text ? `<w:r>${runProps(r, code)}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>` : '';

  const picture = (img: { data: Uint8Array; type: DocxImage['type'] }, alt: string): string => {
    const size = imageSize(img.data, img.type);
    if (!size || !size.w || !size.h) return '';
    const n = images.length + 1;
    images.push({ name: `image${n}.${img.type === 'jpeg' ? 'jpg' : img.type}`, data: img.data, type: img.type });
    const scale = Math.min(1, MAX_WIDTH_EMU / (size.w * EMU_PER_PX), MAX_HEIGHT_EMU / (size.h * EMU_PER_PX));
    const cx = Math.round(size.w * EMU_PER_PX * scale);
    const cy = Math.round(size.h * EMU_PER_PX * scale);
    const name = xmlText(alt || `Picture ${n}`);
    return (
      `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:docPr id="${n}" name="Picture ${n}" descr="${name}"/>` +
      `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}" descr="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="rImg${n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
      `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    );
  };

  /** An inline token's children as runs: `task` swaps a leading `[ ]` or `[x]` for a box. */
  const inline = (children: Token[], task: boolean, bold = false): string => {
    const r: Run = { bold: bold ? 1 : 0, italic: 0, strike: 0, link: null };
    const parts: string[] = [];
    // Runs inside a link gather here until it closes.
    const link: { runs: string[] | null } = { runs: null };
    const push = (x: string) => (link.runs ? link.runs.push(x) : parts.push(x));
    children.forEach((c, i) => {
      switch (c.type) {
        case 'text': {
          let text = c.content;
          if (task && i === 0) text = text.replace(/^\[( |x|X)\]\s+/, (_m, mark: string) => (mark === ' ' ? '\u2610 ' : '\u2611 '));
          push(textRun(text, r));
          break;
        }
        case 'code_inline':
          push(textRun(c.content, r, true));
          break;
        case 'strong_open':
          r.bold++;
          break;
        case 'strong_close':
          r.bold--;
          break;
        case 'em_open':
          r.italic++;
          break;
        case 'em_close':
          r.italic--;
          break;
        case 's_open':
          r.strike++;
          break;
        case 's_close':
          r.strike--;
          break;
        case 'softbreak':
          push(textRun(' ', r));
          break;
        case 'hardbreak':
          push('<w:r><w:br/></w:r>');
          break;
        case 'link_open': {
          const href = attr(c, 'href') ?? '';
          if (safeHref(href) && !href.startsWith('#') && !link.runs) {
            r.link = linkId(href);
            link.runs = [];
          }
          break;
        }
        case 'link_close':
          if (link.runs && r.link !== null) {
            parts.push(`<w:hyperlink r:id="rLink${r.link}" w:history="1">${link.runs.join('')}</w:hyperlink>`);
            link.runs = null;
            r.link = null;
          }
          break;
        case 'image': {
          const alt = c.children ? c.children.map((x) => x.content).join('') : c.content;
          const img = dataImage(attr(c, 'src') ?? '');
          const drawn = img ? picture(img, alt) : '';
          push(drawn || textRun(alt ? `[${alt}]` : '', r));
          break;
        }
        default:
          break;
      }
    });
    if (link.runs) parts.push(...link.runs);
    return parts.join('');
  };

  /** The item's mark, if it hasn't had one yet (and now has), else null. */
  const takeMark = (): string | null => {
    const list = top();
    if (!list?.fresh) return null;
    list.fresh = false;
    return `<w:numPr><w:ilvl w:val="${Math.min(lists.length, 9) - 1}"/><w:numId w:val="${list.num}"/></w:numPr>`;
  };
  /** Where a list's later content lines up: with its items' text. */
  const listIndent = () => `<w:ind w:left="${720 * Math.min(lists.length, 9)}"/>`;

  /** A paragraph's properties: its style, then in a list the item's mark or the indent of its text. */
  const paraProps = (style = heading ? `Heading${heading}` : quote ? 'Quote' : lists.length ? 'ListParagraph' : ''): string => {
    const st = style ? `<w:pStyle w:val="${style}"/>` : '';
    if (!lists.length) return st ? `<w:pPr>${st}</w:pPr>` : '';
    return `<w:pPr>${st}${takeMark() ?? listIndent()}</w:pPr>`;
  };
  /** An empty paragraph holding the item's mark, when the item starts with something that can't carry one. */
  const markFirst = () => {
    if (top()?.fresh) emit(`<w:p>${paraProps('ListParagraph')}</w:p>`);
  };

  const emit = (xml: string) => {
    const row = table?.rows[table.rows.length - 1];
    if (row) row.cells[row.cells.length - 1] += xml;
    else out.push(xml);
  };

  let paraOpen: string | null = null;
  let inTask = false;
  for (const t of tokens) {
    switch (t.type) {
      case 'heading_open':
        heading = Math.min(6, Number(t.tag.slice(1)) || 1);
        paraOpen = paraProps();
        break;
      case 'heading_close':
        heading = 0;
        break;
      case 'paragraph_open':
        paraOpen = table ? '' : paraProps();
        break;
      case 'inline': {
        // The editor saves a kept empty paragraph as a lone `<br />`; markdown-it (html off) would
        // show it as text, so it becomes an empty paragraph, as the other exports read it.
        const kids = /^<br\s*\/?>$/i.test(t.content.trim()) ? [] : (t.children ?? []);
        if (table?.cell) {
          const { head, align } = table.cell;
          const jc = align ? `<w:pPr><w:jc w:val="${align}"/></w:pPr>` : '';
          emit(`<w:p>${jc}${inline(kids, false, head)}</w:p>`);
          break;
        }
        emit(`<w:p>${paraOpen ?? ''}${inline(kids, inTask)}</w:p>`);
        paraOpen = null;
        inTask = false;
        break;
      }
      case 'bullet_list_open':
        markFirst();
        lists.push({ num: 1, fresh: false });
        break;
      case 'ordered_list_open': {
        markFirst();
        // 0 is a real start; only a missing or unreadable one means 1.
        const raw = attr(t, 'start');
        const start = raw === null ? 1 : Number(raw);
        ordered.push({ start: Number.isFinite(start) ? start : 1, level: Math.min(lists.length, 8) });
        lists.push({ num: ordered.length + 1, fresh: false });
        break;
      }
      case 'bullet_list_close':
      case 'ordered_list_close':
        lists.pop();
        break;
      case 'list_item_open':
        top()!.fresh = true;
        inTask = true;
        break;
      case 'list_item_close':
        // An item with no paragraph of its own (empty) still gets its mark.
        markFirst();
        inTask = false;
        break;
      case 'blockquote_open':
        quote++;
        break;
      case 'blockquote_close':
        quote--;
        break;
      case 'fence':
      case 'code_block': {
        const lines = t.content.replace(/\n$/, '').split('\n');
        // The first line carries the item's mark when the item starts with the code.
        for (const line of lines) {
          const place = lists.length ? (takeMark() ?? listIndent()) : '';
          emit(`<w:p><w:pPr><w:pStyle w:val="Code"/>${place}</w:pPr>${textRun(line, { bold: 0, italic: 0, strike: 0, link: null })}</w:p>`);
        }
        break;
      }
      case 'hr':
        emit('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>');
        break;
      case 'table_open':
        // A table can't hold the item's mark: it goes on a paragraph before, and the table lines up with the item's text.
        markFirst();
        table = { rows: [], cell: null, indent: 720 * Math.min(lists.length, 9) };
        break;
      case 'tr_open':
        table!.rows.push({ head: false, cells: [] });
        break;
      case 'th_open':
      case 'td_open': {
        const row = table!.rows[table!.rows.length - 1]!;
        row.head = t.type === 'th_open';
        row.cells.push('');
        table!.cell = { head: row.head, align: /text-align:\s*(left|center|right)/.exec(attr(t, 'style') ?? '')?.[1] ?? null };
        break;
      }
      case 'th_close':
      case 'td_close':
        table!.cell = null;
        break;
      case 'table_close': {
        const tb = table!;
        table = null;
        const cols = Math.max(1, ...tb.rows.map((r) => r.cells.length));
        const rows = tb.rows
          .map(({ head, cells }) => {
            const tcs = cells.map((c) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${c || '<w:p/>'}</w:tc>`).join('');
            return `<w:tr>${head ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${tcs}</w:tr>`;
          })
          .join('');
        out.push(
          `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/>${tb.indent ? `<w:tblInd w:w="${tb.indent}" w:type="dxa"/>` : ''}</w:tblPr><w:tblGrid>${'<w:gridCol/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl><w:p/>`,
        );
        break;
      }
      default:
        break;
    }
  }
  return { body: out.join(''), links, images, ordered };
}

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function stylesXml(): string {
  const heading = (n: number, size: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  return (
    XML +
    `<w:styles ${NS}>` +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    [36, 30, 26, 24, 22, 22].map((s, i) => heading(i + 1, s)).join('') +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/><w:contextualSpacing/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BBBBBB"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="AAAAAA"/>`).join('') +
    '</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '</w:styles>'
  );
}

function numberingXml(ordered: DocxParts['ordered']): string {
  const bullets = ['\u2022', '\u25E6', '\u25AA'];
  const formats = ['decimal', 'lowerLetter', 'lowerRoman'];
  const level = (i: number, fmt: string, text: string, font = '') =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
    `<w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr>${font}</w:lvl>`;
  const levels = (f: (i: number) => string) => Array.from({ length: 9 }, (_, i) => f(i)).join('');
  const abstract =
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels((i) => level(i, 'bullet', bullets[i % 3]!, '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr>'))}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels((i) => level(i, formats[i % 3]!, `%${i + 1}.`))}</w:abstractNum>`;
  const nums =
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
    ordered
      .map(
        (o, i) =>
          `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${o.level}"><w:startOverride w:val="${Math.max(0, Math.min(o.start, 32767))}"/></w:lvlOverride></w:num>`,
      )
      .join('');
  return `${XML}<w:numbering ${NS}>${abstract}${nums}</w:numbering>`;
}

/** The Word package for a document, as the files inside the zip. Pure apart from the date. */
export function docxFiles(title: string, markdown: string, now = new Date()): Record<string, string | Uint8Array> {
  const parts = docxParts(markdown);
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rels = [
    '<Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '<Relationship Id="rNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>',
    ...parts.links.map(
      (href, i) =>
        `<Relationship Id="rLink${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlText(href)}" TargetMode="External"/>`,
    ),
    ...parts.images.map(
      (img, i) => `<Relationship Id="rImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${img.name}"/>`,
    ),
  ];
  const files: Record<string, string | Uint8Array> = {
    '[Content_Types].xml':
      XML +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>',
    '_rels/.rels':
      XML +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '<Relationship Id="rCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rApp" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>',
    'docProps/core.xml':
      XML +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
      'xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${xmlText(title)}</dc:title>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>` +
      '</cp:coreProperties>',
    'docProps/app.xml':
      XML + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>EdgeChat</Application></Properties>',
    'word/_rels/document.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`,
    'word/styles.xml': stylesXml(),
    'word/numbering.xml': numberingXml(parts.ordered),
    'word/document.xml':
      `${XML}<w:document ${NS}><w:body>${parts.body}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>',
  };
  for (const img of parts.images) files[`word/media/${img.name}`] = img.data;
  return files;
}

/** A document as a .docx file. */
export async function docxBlob(title: string, markdown: string): Promise<Blob> {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(docxFiles(title, markdown))) zip.file(name, data);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
}
