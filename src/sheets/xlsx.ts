/**
 * Excel files (.xlsx), written and read here rather than with a library: SheetJS's npm release is
 * years out of date and carries known advisories, and newer builds come only from its own server.
 * An .xlsx is a zip of XML parts; one sheet of values and formulas needs only a few of them.
 */
import { autoFormat, CellError, display, evaluateBook, evaluateGrid, isErrorCode, literal, renameSheetRefs, type Value } from './formula';
import { parseRef, refName, shiftFormula, trimGrid, type Grid } from './grid';
import { dateFields, formatDate, parseDateFormat } from './dates';
import { BUILTIN_FORMATS, canonicalFormat, xlsxFormatCode, type Formats } from './numfmt';

// ---- Zip ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of `files`, stored without compression: small sheets don't need it, and it keeps this short. */
export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const v = new DataView(local.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x0800, true); // UTF-8 names
    v.setUint16(8, 0, true); // stored
    v.setUint32(14, crc, true);
    v.setUint32(18, f.data.length, true);
    v.setUint32(22, f.data.length, true);
    v.setUint16(26, name.length, true);
    local.set(name, 30);
    const entry = new Uint8Array(46 + name.length);
    const w = new DataView(entry.buffer);
    w.setUint32(0, 0x02014b50, true);
    w.setUint16(4, 20, true);
    w.setUint16(6, 20, true);
    w.setUint16(8, 0x0800, true);
    w.setUint32(16, crc, true);
    w.setUint32(20, f.data.length, true);
    w.setUint32(24, f.data.length, true);
    w.setUint16(28, name.length, true);
    w.setUint32(42, offset, true);
    entry.set(name, 46);
    parts.push(local, f.data);
    central.push(entry);
    offset += local.length + f.data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** How much one part of a zip may unpack to here: far more than a sheet of the size kept needs. */
export const MAX_PART_BYTES = 64 * 1024 * 1024;

/**
 * The files in a zip, compressed (deflate) or stored, read from its central directory. Only the
 * names `want` accepts are unpacked, and together they stop at `maxBytes` with an error, so a small
 * file that unpacks to gigabytes can't use up a phone's memory.
 */
export async function unzip(bytes: Uint8Array, want: (name: string) => boolean = () => true, maxBytes = MAX_PART_BYTES): Promise<Map<string, Uint8Array>> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('This isn’t an Excel file.');
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  let left = maxBytes;
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) throw new Error('This Excel file is damaged.');
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    // A name twice would be unpacked twice but kept once, outside the budget's count.
    if (seen.has(name)) throw new Error('This Excel file is damaged.');
    seen.add(name);
    if (local + 30 > bytes.length) throw new Error('This Excel file is damaged.');
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    let part: Uint8Array | undefined;
    if (method === 0) part = data;
    else if (method === 8) part = await inflate(data, left);
    if (!part) continue;
    left -= part.length;
    if (left < 0) throw new Error(TOO_BIG);
    out.set(name, part);
  }
  return out;
}

const TOO_BIG = 'This Excel file is too large to open here.';

async function inflate(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(TOO_BIG);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// ---- Writing ----

const xml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Control characters XML 1.0 can't hold (all below a space but tab, line feed and return).
    .replace(/[^\t\n\r\x20-\uffff]/gu, (ch) => (ch.codePointAt(0)! > 0xffff ? ch : ''));

/**
 * Functions newer than the file format, which files name with a prefix (`_xlfn.XLOOKUP`): without
 * it Excel reads the name as unknown and shows #NAME?.
 */
const NEWER_FUNCTIONS: Record<string, string> = {
  CONCAT: '_xlfn.CONCAT',
  DAYS: '_xlfn.DAYS',
  FILTER: '_xlfn._xlws.FILTER',
  SEQUENCE: '_xlfn.SEQUENCE',
  SORT: '_xlfn._xlws.SORT',
  SORTBY: '_xlfn.SORTBY',
  UNIQUE: '_xlfn.UNIQUE',
  XLOOKUP: '_xlfn.XLOOKUP',
};
const NEWER_CALL = new RegExp(`(^|[^A-Za-z0-9_.$])(${Object.keys(NEWER_FUNCTIONS).join('|')})(?=\\s*\\()`, 'gi');

/** A formula's text outside "text" and 'sheet names', changed by `f`; what's quoted is kept as it is. */
function outsideQuotes(src: string, f: (part: string) => string): string {
  let out = '';
  let part = '';
  let quote: '"' | "'" | null = null;
  for (const ch of src) {
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      out += f(part) + ch;
      part = '';
      quote = ch;
    } else part += ch;
  }
  return out + f(part);
}

/** A formula as files store it: commas between arguments, whatever was typed, and newer functions prefixed. */
function storedFormula(raw: string): string {
  return outsideQuotes(raw.slice(1), (part) =>
    part.replace(/;/g, ',').replace(NEWER_CALL, (_, before: string, name: string) => `${before}${NEWER_FUNCTIONS[name.toUpperCase()]}`),
  );
}

/** A formula as a file stores it, as the sheet reads it: without the prefixes on newer functions. */
function readFormula(src: string): string {
  return outsideQuotes(src, (part) => part.replace(/(^|[^A-Za-z0-9_.$])_xlfn\.(?:_xlws\.)?(?=[A-Za-z][A-Za-z0-9_.]*\s*\()/gi, '$1'));
}

function cellXml(ref: string, raw: string, v: Value, style = 0): string {
  const formula = raw.startsWith('=') && raw.length > 1 ? `<f>${xml(storedFormula(raw))}</f>` : '';
  const s = style ? ` s="${style}"` : '';
  if (v instanceof CellError) return `<c r="${ref}"${s} t="e">${formula}<v>${xml(v.code === '#CYCLE!' ? '#REF!' : v.code)}</v></c>`;
  if (typeof v === 'number') return `<c r="${ref}"${s}>${formula}<v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${s} t="b">${formula}<v>${v ? 1 : 0}</v></c>`;
  if (formula) return `<c r="${ref}"${s} t="str">${formula}<v>${xml(v ?? '')}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(v ?? '')}</t></is></c>`;
}

/**
 * The styles part for the number formats in use, and each format's style index for the cells
 * (0 is the default style). Codes Excel knows by id use that id; the rest get ids from 164 up.
 */
function stylesXml(codes: string[]): { xml: string; index: Map<string, number> } {
  const builtin = new Map(Object.entries(BUILTIN_FORMATS).map(([id, code]) => [code, Number(id)]));
  const custom: string[] = [];
  const xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const index = new Map<string, number>();
  for (const code of codes) {
    let id = builtin.get(code);
    if (id === undefined) {
      id = 164 + custom.length;
      custom.push(`<numFmt numFmtId="${id}" formatCode="${xml(xlsxFormatCode(code))}"/>`);
    }
    index.set(code, xfs.length);
    xfs.push(`<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`);
  }
  return {
    index,
    xml:
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      (custom.length ? `<numFmts count="${custom.length}">${custom.join('')}</numFmts>` : '') +
      '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>',
  };
}

/** One sheet as an .xlsx file, formulas kept, with their current values for apps that don't recalculate. */
export function toXlsx(grid: Grid, sheetName = 'Sheet1', formats?: Formats): Uint8Array {
  return toXlsxBook([formats ? { name: sheetName, grid, formats } : { name: sheetName, grid }]);
}

/** A sheet's name as Excel allows it: no \\ / ? * [ ] :, at most 31 characters, and not the same as an earlier one. */
function xlsxName(raw: string, taken: Set<string>): string {
  // Characters the file's XML can't hold go first, so two names can't end up the same there.
  const base = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/[\\/?*[\]:]/g, ' ').replace(/^'+|'+$/g, '').slice(0, 31).trim() || 'Sheet1';
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - String(i).length - 1).trim()} ${i}`;
  taken.add(name.toLowerCase());
  return name;
}

/** An .xlsx file with these sheets, in order. */
export function toXlsxBook(pages: { name: string; grid: Grid; formats?: Formats }[]): Uint8Array {
  // One list of number formats for the workbook: only those of cells that are written.
  // Worked out together, so a formula that reads another sheet stores that sheet's value.
  const all = evaluateBook(pages.map((p) => ({ name: p.name, grid: trimGrid(p.grid) })));
  // The names as the file can hold them; formulas that read a sheet whose name had to change
  // there follow it, so they still read it when the file is opened.
  const taken = new Set<string>();
  const exported = pages.map((p) => xlsxName(p.name, taken));
  const renames = new Map<string, string>();
  pages.forEach((p, i) => {
    const k = p.name.toLocaleLowerCase();
    if (exported[i] !== p.name && !renames.has(k)) renames.set(k, exported[i]!);
  });
  const follow = (raw: string) => (renames.size && raw.startsWith('=') && raw.includes('!') ? renameSheetRefs(raw, (n) => renames.get(n.toLocaleLowerCase())) : raw);
  const book = pages.map((p, i) => ({ ...p, g: trimGrid(p.grid).map((row) => row.map(follow)), values: all[i]! }));
  // A cell's own format, else a date's when it holds one (see autoFormat), so Excel shows it as a date too.
  const formatOf = (formats: Formats | undefined, raw: string, c: number, r: number) => (raw === '' ? undefined : formats?.[refName(c, r)] || autoFormat(raw));
  const used = [...new Set(book.flatMap(({ g, formats }) => g.flatMap((row, r) => row.flatMap((raw, c) => formatOf(formats, raw, c, r) ?? []))))].sort();
  const styles = used.length ? stylesXml(used) : null;
  const sheetXml = ({ g, values, formats }: (typeof book)[number]) =>
    g
      .map((row, r) => {
        const cells = row
          .map((raw, c) => {
            if (raw === '') return '';
            const ref = refName(c, r);
            const code = formatOf(formats, raw, c, r);
            return cellXml(ref, raw, values[r]![c]!, code ? (styles?.index.get(code) ?? 0) : 0);
          })
          .join('');
        return cells ? `<row r="${r + 1}">${cells}</row>` : '';
      })
      .join('');
  const names = exported.map(xml);
  const n = Math.max(1, book.length);
  const enc = new TextEncoder();
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const each = (f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('');
  const files: Record<string, string> = {
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      each((i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`) +
      (styles ? '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' : '') +
      '</Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${each((i) => `<sheet name="${names[i] ?? 'Sheet1'}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)}</sheets>` +
      // Recalculate on open, so the values follow the formulas in every app.
      '<calcPr fullCalcOnLoad="1"/></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      each((i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`) +
      (styles ? `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` : '') +
      '</Relationships>',
  };
  for (let i = 0; i < n; i++) {
    const page = book[i];
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${page ? sheetXml(page) : ''}</sheetData></worksheet>`;
  }
  if (styles) files['xl/styles.xml'] = styles.xml;
  return zip(Object.entries(files).map(([n, s]) => ({ name: n, data: enc.encode(head + s) })));
}

/**
 * The values for a CSV file: formulas worked out. Text that another app would take for a formula
 * ("=…", "+…", "-…", "@…") gets a leading apostrophe, as spreadsheets mark text, so opening the
 * file never runs anything.
 */
export function valuesGrid(grid: Grid, worked?: Value[][], formats?: Formats): Grid {
  const g = trimGrid(grid);
  // Values worked out with the other sheets (for formulas that read them) line up with the grid's
  // cells; trimming only drops empty rows and columns at the ends.
  const values = worked ? g.map((row, r) => row.map((_, c) => worked[r]?.[c] ?? null)) : evaluateGrid(g);
  return values.map((row, r) =>
    row.map((v, c) => {
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return `'${v}`;
      // A date is written year first (2027-01-31), which other programs read back as a date; other numbers as they are.
      const code = typeof v === 'number' ? formats?.[refName(c, r)] || autoFormat(g[r]![c]!) : undefined;
      const date = code && parseDateFormat(code) ? formatDate(v as number, fileDateFormat(code)) : null;
      return date ?? display(v);
    }),
  );
}

/** The year-first form of a date or time format, as a file of values writes it. */
function fileDateFormat(code: string): string {
  const f = dateFields(code);
  return [f?.date ? 'yyyy-mm-dd' : '', f?.time ? 'hh:mm:ss' : ''].filter(Boolean).join(' ') || 'yyyy-mm-dd';
}

// ---- Reading ----

const unxml = (s: string) =>
  s.replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, dec: string, hex: string) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' } as Record<string, string>)[m]!,
  );

/** An attribute's value from a tag's attributes, in either kind of quotes. */
const attr = (attrs: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? unxml(m[1] ?? m[2] ?? '') : undefined;
};

/** An element's pattern, with or without a namespace prefix (`<c>` or `<x:c>`). */
const el = (name: string) => `<(?:[\\w.-]+:)?${name}`;
const close = (name: string) => `</(?:[\\w.-]+:)?${name}\\s*>`;

/** Text runs of a string item (`<si>` or `<is>`), without phonetic hints. */
const runs = (s: string) =>
  [...s.replace(new RegExp(`${el('rPh')}\\b[\\s\\S]*?${close('rPh')}`, 'g'), '').matchAll(new RegExp(`${el('t')}(?:\\s[^>]*)?>([\\s\\S]*?)${close('t')}|${el('t')}(?:\\s[^>]*)?/>`, 'g'))]
    .map((m) => unxml(m[1] ?? ''))
    .join('');

/** Text from a text cell, as typed here: marked with an apostrophe where it would read as a number, TRUE/FALSE or a formula. */
const asText = (s: string) => (s.startsWith('=') || literal(s) !== s ? `'${s}` : s);

/** A relationship's target, relative to the workbook in xl/, as a path inside the zip. */
function partPath(target: string): string {
  const parts = target.startsWith('/') ? [] : ['xl'];
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** XML text without its comments, in one pass. An unclosed comment runs to the end. */
function withoutComments(xml: string): string {
  let out = '';
  let at = 0;
  for (let open = xml.indexOf('<!--'); open >= 0; open = xml.indexOf('<!--', at)) {
    out += xml.slice(at, open);
    const end = xml.indexOf('-->', open + 4);
    if (end < 0) return out;
    at = end + 3;
  }
  return out + xml.slice(at);
}

/**
 * What's inside the first element of this name, or '' if there is none or it isn't closed. Each
 * scan runs once over the text, so a part with many unclosed tags doesn't take quadratic time.
 */
function section(xml: string, name: string): string {
  const open = new RegExp(`${el(name)}(?:\\s[^<>]*)?>`).exec(xml);
  if (!open || open[0].endsWith('/>')) return '';
  const rest = xml.slice(open.index + open[0].length);
  const end = rest.search(new RegExp(close(name)));
  return end < 0 ? '' : rest.slice(0, end);
}

/**
 * Each cell style's number format (by the style's index), from a workbook's styles part: only the
 * formats this app understands, written as the menu writes them.
 */
// A child tag's attributes stop at the next `<` (which an attribute can't hold), so a run of
// unclosed tags is skipped in one pass; a `>` inside an attribute, as in `[>=100]`, still reads.
function styleFormats(part: string | null): (string | null)[] {
  if (!part) return [];
  const styles = withoutComments(part);
  const custom = new Map<number, string>();
  // Only the workbook's own formats: a differential format (`<dxf>`) may reuse an ID for another code.
  for (const m of section(styles, 'numFmts').matchAll(new RegExp(`${el('numFmt')}\\b([^<]*)>`, 'g'))) {
    const id = Number(attr(m[1]!, 'numFmtId'));
    const code = attr(m[1]!, 'formatCode');
    if (Number.isInteger(id) && code !== undefined) custom.set(id, code);
  }
  const xfs = section(styles, 'cellXfs');
  return [...xfs.matchAll(new RegExp(`${el('xf')}\\b([^<]*)>`, 'g'))].map((m) => {
    const id = Number(attr(m[1]!, 'numFmtId') ?? 0);
    const code = custom.get(id) ?? BUILTIN_FORMATS[id];
    return code ? canonicalFormat(code) : null;
  });
}

/** A sheet read from an .xlsx file: what was typed (formulas as "=…", values as text), with the number formats this app understands. */
export interface XlsxSheet {
  name: string;
  grid: Grid;
  formats?: Formats;
}

/** The first sheet of an .xlsx file. */
export async function fromXlsx(
  bytes: Uint8Array,
  limits: { rows: number; cols: number },
  maxBytes = MAX_PART_BYTES,
): Promise<{ grid: Grid; name: string; cut: boolean; formats?: Formats }> {
  const { sheets, cut } = await fromXlsxBook(bytes, limits, 1, maxBytes);
  const first = sheets[0]!;
  const out = { grid: first.grid, name: first.name, cut };
  return first.formats ? { ...out, formats: first.formats } : out;
}

/**
 * The worksheets of an .xlsx file in order, up to `maxSheets` of them. `cut` says cells beyond the
 * limits were left out, `more` that sheets beyond `maxSheets` were, and `unread` counts worksheets
 * listed that couldn't be found in the file. Chart sheets and other parts aren't read (on purpose,
 * so not counted).
 */
export async function fromXlsxBook(
  bytes: Uint8Array,
  limits: { rows: number; cols: number },
  maxSheets: number,
  maxBytes = MAX_PART_BYTES,
): Promise<{ sheets: XlsxSheet[]; cut: boolean; more: boolean; unread: number }> {
  // First the workbook and its relationships, which say where the sheets and the shared strings
  // are; then only those. Nothing else in the file (pictures, charts) is unpacked.
  const dec = new TextDecoder();
  const files = new Map<string, Uint8Array>();
  // One budget for everything unpacked, across both steps.
  let left = maxBytes;
  const load = async (names: string[]) => {
    for (const [n, f] of await unzip(bytes, (n) => names.includes(n.replace(/^\//, '')), left)) {
      files.set(n.replace(/^\//, ''), f);
      left -= f.length;
    }
  };
  const text = (n: string) => {
    const f = files.get(n);
    return f ? dec.decode(f) : null;
  };
  await load(['xl/workbook.xml', 'xl/_rels/workbook.xml.rels']);
  const book = text('xl/workbook.xml');
  if (!book) throw new Error('This isn’t an Excel workbook.');
  const rels = [...(text('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*)>/g)].map((m) => m[1]!);
  // Each sheet listed in the workbook with the part it's in. A chart, dialog or macro sheet is
  // passed over; a sheet whose relationship isn't found is taken, when it's the first, to be in
  // the usual first worksheet part, as before.
  const listed = [...withoutComments(book).matchAll(/<(?:[\w.-]+:)?sheet\b([^>]*)>/g)].map((m) => m[1]!);
  const found: { name: string; path: string }[] = [];
  /** Worksheets listed that can't be read: no part they're in, or no such part in the file. */
  let unread = 0;
  listed.forEach((a, i) => {
    const rid = attr(a, '[\\w.-]+:id');
    const target = rid ? rels.find((r) => attr(r, 'Id') === rid) : undefined;
    if (target && /\/(?:chartsheet|dialogsheet|macrosheet)$/i.test(attr(target, 'Type') ?? '')) return;
    const path = target && attr(target, 'Target') ? partPath(attr(target, 'Target')!) : i === 0 ? 'xl/worksheets/sheet1.xml' : null;
    if (path) found.push({ name: attr(a, 'name') ?? `Sheet${i + 1}`, path });
    else unread++;
  });
  if (!found.length) found.push({ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' });
  const wanted = found.slice(0, Math.max(1, maxSheets));
  const stringsRel = rels.find((a) => /\/sharedStrings$/.test(attr(a, 'Type') ?? ''));
  const stringsPath = partPath((stringsRel && attr(stringsRel, 'Target')) ?? 'sharedStrings.xml');
  const stylesRel = rels.find((a) => /\/styles$/.test(attr(a, 'Type') ?? ''));
  const stylesPath = partPath((stylesRel && attr(stylesRel, 'Target')) ?? 'styles.xml');
  await load([...wanted.map((w) => w.path), stringsPath, stylesPath]);
  const cellFormats = styleFormats(text(stylesPath));
  // A workbook can count its dates from 1904 (Excel for Mac once did); the sheet counts from 1900.
  const from1904 = /<(?:[\w.-]+:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](?:1|true)["']/i.test(withoutComments(book));
  // An empty item may be written <si/>; it still takes its place in the list.
  const siRe = new RegExp(`${el('si')}\\b[^>]*?(?:/>|>([\\s\\S]*?)${close('si')})`, 'g');
  const shared = [...(text(stringsPath) ?? '').matchAll(siRe)].map((m) => runs(m[1] ?? ''));
  const sheets: XlsxSheet[] = [];
  let cut = false;
  for (const w of wanted) {
    const part = text(w.path);
    if (part === null) {
      unread++;
      continue;
    }
    const read = readCells(part, shared, cellFormats, limits, from1904);
    cut ||= read.cut;
    sheets.push(read.formats ? { name: w.name, grid: read.grid, formats: read.formats } : { name: w.name, grid: read.grid });
  }
  if (!sheets.length) throw new Error('This workbook’s first sheet couldn’t be read.');
  return { sheets, cut, more: found.length > wanted.length, unread };
}

/** The cells of one worksheet part. */
function readCells(
  sheet: string,
  shared: string[],
  cellFormats: (string | null)[],
  limits: { rows: number; cols: number },
  from1904 = false,
): { grid: Grid; cut: boolean; formats?: Formats } {
  const formats: Formats = {};
  /** Shared formulas by their `si`: the first cell's formula and where that cell is. */
  const sharedFormulas = new Map<string, { src: string; c: number; r: number }>();
  const grid: Grid = [];
  let cut = false;
  const cellRe = new RegExp(`${el('c')}\\b([^>]*?)(?:/>|>([\\s\\S]*?)${close('c')})`, 'g');
  const fRe = new RegExp(`${el('f')}\\b([^>]*?)(?:/>|>([\\s\\S]*?)${close('f')})`);
  const vRe = new RegExp(`${el('v')}(?:\\s[^>]*)?>([\\s\\S]*?)${close('v')}`);
  for (const m of sheet.matchAll(cellRe)) {
    const attrs = m[1]!;
    const body = m[2] ?? '';
    const p = parseRef(attr(attrs, 'r') ?? '');
    if (!p) continue;
    const type = attr(attrs, 't');
    const fm = fRe.exec(body);
    let formula = fm?.[2] !== undefined ? readFormula(unxml(fm[2])) : undefined;
    if (fm && attr(fm[1]!, 't') === 'shared') {
      const si = attr(fm[1]!, 'si') ?? '';
      const def = sharedFormulas.get(si);
      // The first cell of a shared formula holds it; the others take it moved to where they are.
      if (formula) sharedFormulas.set(si, { src: formula, c: p.c, r: p.r });
      else if (def) formula = shiftFormula(`=${def.src}`, p.c - def.c, p.r - def.r).slice(1);
    }
    const v = vRe.exec(body)?.[1];
    let raw: string;
    if (formula) raw = `=${formula}`;
    else if (type === 's') raw = asText(shared[Number(v)] ?? '');
    else if (type === 'inlineStr') raw = asText(runs(body));
    else if (type === 'str') raw = asText(v === undefined ? '' : unxml(v));
    else if (type === 'b') raw = v === '1' ? 'TRUE' : 'FALSE';
    // An error typed as a value stays an error, written as a formula the sheet reads.
    else if (type === 'e' && v !== undefined && isErrorCode(unxml(v))) raw = `=${unxml(v).toUpperCase()}`;
    else raw = v === undefined ? '' : unxml(v);
    if (raw === '' || raw === "'") continue;
    // Only a cell that holds something counts as left out; an empty styled one doesn't.
    if (p.r >= limits.rows || p.c >= limits.cols) {
      cut = true;
      continue;
    }
    const format = cellFormats[Number(attr(attrs, 's') ?? 0)];
    // A date counted from 1904 is 1462 days later counted from 1900; a time alone stays as it is.
    if (from1904 && format && !formula && (type === null || type === undefined || type === 'n') && raw !== '' && Number.isFinite(Number(raw)) && dateFields(format)?.date) {
      raw = String(Number(raw) + 1462);
    }
    while (grid.length <= p.r) grid.push([]);
    grid[p.r]![p.c] = raw;
    if (format) formats[refName(p.c, p.r)] = format;
  }
  const out = { grid: grid.map((row) => Array.from({ length: row.length }, (_, c) => row[c] ?? '')), cut };
  return Object.keys(formats).length ? { ...out, formats } : out;
}
