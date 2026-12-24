/**
 * Excel files (.xlsx), written and read here rather than with a library: SheetJS's npm release is
 * years out of date and carries known advisories, and newer builds come only from its own server.
 * An .xlsx is a zip of XML parts; one sheet of values and formulas needs only a few of them.
 */
import { CellError, display, evaluateGrid, type Value } from './formula';
import { parseRef, refName, trimGrid, type Grid } from './grid';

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

/** The files in a zip, compressed (deflate) or stored, read from its central directory. */
export async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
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
    if (local + 30 > bytes.length) throw new Error('This Excel file is damaged.');
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, await inflate(data));
  }
  return out;
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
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

/** A formula as files store it: commas between arguments, whatever was typed. */
function storedFormula(raw: string): string {
  let out = '';
  let quoted = false;
  for (const ch of raw.slice(1)) {
    if (ch === '"') quoted = !quoted;
    out += !quoted && ch === ';' ? ',' : ch;
  }
  return out;
}

function cellXml(ref: string, raw: string, v: Value): string {
  const formula = raw.startsWith('=') && raw.length > 1 ? `<f>${xml(storedFormula(raw))}</f>` : '';
  if (v instanceof CellError) return `<c r="${ref}" t="e">${formula}<v>${xml(v.code === '#CYCLE!' ? '#REF!' : v.code)}</v></c>`;
  if (typeof v === 'number') return `<c r="${ref}">${formula}<v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}" t="b">${formula}<v>${v ? 1 : 0}</v></c>`;
  if (formula) return `<c r="${ref}" t="str">${formula}<v>${xml(v ?? '')}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v ?? '')}</t></is></c>`;
}

/** One sheet as an .xlsx file, formulas kept, with their current values for apps that don't recalculate. */
export function toXlsx(grid: Grid, sheetName = 'Sheet1'): Uint8Array {
  const g = trimGrid(grid);
  const values = evaluateGrid(g);
  const rows = g
    .map((row, r) => {
      const cells = row.map((raw, c) => (raw === '' ? '' : cellXml(refName(c, r), raw, values[r]![c]!))).join('');
      return cells ? `<row r="${r + 1}">${cells}</row>` : '';
    })
    .join('');
  const name = xml(sheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || 'Sheet1');
  const enc = new TextEncoder();
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files: Record<string, string> = {
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets>` +
      // Recalculate on open, so the values follow the formulas in every app.
      '<calcPr fullCalcOnLoad="1"/></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '</Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
  };
  return zip(Object.entries(files).map(([n, s]) => ({ name: n, data: enc.encode(head + s) })));
}

/**
 * The values for a CSV file: formulas worked out. Text that another app would take for a formula
 * ("=…", "+…", "-…", "@…") gets a leading apostrophe, as spreadsheets mark text, so opening the
 * file never runs anything.
 */
export function valuesGrid(grid: Grid): Grid {
  const g = trimGrid(grid);
  const values = evaluateGrid(g);
  return values.map((row) => row.map((v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : display(v))));
}

// ---- Reading ----

const unxml = (s: string) =>
  s.replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, dec: string, hex: string) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' } as Record<string, string>)[m]!,
  );

/** Text runs of a string item (`<si>` or `<is>`), without phonetic hints. */
const runs = (s: string) =>
  [...s.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => unxml(m[1] ?? '')).join('');

/** The first sheet of an .xlsx file as a grid of what was typed: formulas as "=…", values as text. */
export async function fromXlsx(bytes: Uint8Array, limits: { rows: number; cols: number }): Promise<{ grid: Grid; name: string; cut: boolean }> {
  const files = await unzip(bytes);
  const dec = new TextDecoder();
  const text = (n: string) => {
    const f = files.get(n);
    return f ? dec.decode(f) : null;
  };
  const book = text('xl/workbook.xml');
  if (!book) throw new Error('This isn’t an Excel workbook.');
  const first = /<sheet\b[^>]*>/.exec(book)?.[0] ?? '';
  const name = unxml(/\bname="([^"]*)"/.exec(first)?.[1] ?? 'Sheet1');
  const rid = /\br:id="([^"]*)"/.exec(first)?.[1];
  const rels = text('xl/_rels/workbook.xml.rels') ?? '';
  const target = rid ? new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*>`).exec(rels)?.[0] : undefined;
  const path = /\bTarget="([^"]*)"/.exec(target ?? '')?.[1] ?? 'worksheets/sheet1.xml';
  const sheet = text(path.startsWith('/') ? path.slice(1) : `xl/${path}`);
  if (!sheet) throw new Error('This workbook’s first sheet couldn’t be read.');
  const shared = [...(text('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1]!));
  const grid: Grid = [];
  let cut = false;
  for (const m of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[1]!;
    const body = m[2] ?? '';
    const p = parseRef(/\br="([^"]+)"/.exec(attrs)?.[1] ?? '');
    if (!p) continue;
    if (p.r >= limits.rows || p.c >= limits.cols) {
      cut = true;
      continue;
    }
    const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
    const f = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(body)?.[1];
    const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
    let raw: string;
    if (f !== undefined) raw = `=${unxml(f)}`;
    else if (type === 's') raw = shared[Number(v)] ?? '';
    else if (type === 'inlineStr') raw = runs(body);
    else if (type === 'b') raw = v === '1' ? 'TRUE' : 'FALSE';
    else raw = v === undefined ? '' : unxml(v);
    if (raw === '') continue;
    while (grid.length <= p.r) grid.push([]);
    grid[p.r]![p.c] = raw;
  }
  return { grid: grid.map((row) => Array.from({ length: row.length }, (_, c) => row[c] ?? '')), name, cut };
}
