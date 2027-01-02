import { describe, expect, it } from 'vitest';
import { CellError, evaluateGrid } from '../src/sheets/formula';
import { crc32, fromXlsx, toXlsx, unzip, valuesGrid, zip } from '../src/sheets/xlsx';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A zip whose entries are deflated, as Excel writes them. */
async function deflatedZip(files: Record<string, string>): Promise<Uint8Array> {
  const stored = zip(Object.entries(files).map(([name, s]) => ({ name, data: enc.encode(s) })));
  // Rebuild with method 8 by hand: compress each entry and rewrite the headers.
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, s] of Object.entries(files)) {
    const raw = enc.encode(s);
    const comp = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const n = enc.encode(name);
    const local = new Uint8Array(30 + n.length);
    const v = new DataView(local.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(8, 8, true);
    v.setUint32(14, crc32(raw), true);
    v.setUint32(18, comp.length, true);
    v.setUint32(22, raw.length, true);
    v.setUint16(26, n.length, true);
    local.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const w = new DataView(c.buffer);
    w.setUint32(0, 0x02014b50, true);
    w.setUint16(10, 8, true);
    w.setUint32(16, crc32(raw), true);
    w.setUint32(20, comp.length, true);
    w.setUint32(24, raw.length, true);
    w.setUint16(28, n.length, true);
    w.setUint32(42, offset, true);
    c.set(n, 46);
    parts.push(local, comp);
    central.push(c);
    offset += local.length + comp.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, central.length, true);
  e.setUint16(10, central.length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, offset, true);
  void stored;
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('zip', () => {
  it('has the standard CRC-32', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
  });

  it('reads back what it writes', async () => {
    const files = await unzip(zip([{ name: 'a.txt', data: enc.encode('héllo') }, { name: 'dir/b.xml', data: enc.encode('<b/>') }]));
    expect(dec.decode(files.get('a.txt'))).toBe('héllo');
    expect(dec.decode(files.get('dir/b.xml'))).toBe('<b/>');
  });

  it('turns away what isn’t a zip', async () => {
    await expect(unzip(enc.encode('not a zip at all, just some text here'))).rejects.toThrow(/Excel/);
  });
});

describe('Excel files', () => {
  const grid = [
    ['Item', 'Price', 'Qty', 'Total'],
    ['Tea & "biscuits"', '2.5', '4', '=B2*C2'],
    ['Cake', '3', '2', '=B3*C3'],
    ['', '', 'Sum', '=SUM(D2:D3)'],
    ['', '', 'Big?', '=IF(D4>10;"yes";"no")'],
    ['', '', 'Err', '=1/0'],
  ];

  it('writes formulas with their values, and reads them back', async () => {
    const bytes = toXlsx(grid, 'Shopping: list');
    const files = await unzip(bytes);
    const sheet = dec.decode(files.get('xl/worksheets/sheet1.xml'));
    expect(sheet).toContain('<c r="D4"><f>SUM(D2:D3)</f><v>16</v></c>');
    expect(sheet).toContain('<c r="D5" t="str"><f>IF(D4&gt;10,&quot;yes&quot;,&quot;no&quot;)</f><v>yes</v></c>');
    expect(sheet).toContain('<c r="D6" t="e"><f>1/0</f><v>#DIV/0!</v></c>');
    expect(sheet).toContain('Tea &amp; &quot;biscuits&quot;');
    expect(dec.decode(files.get('xl/workbook.xml'))).toContain('name="Shopping  list"');
    const back = await fromXlsx(bytes, { rows: 100, cols: 10 });
    expect(back.name).toBe('Shopping  list');
    expect(back.grid[1]).toEqual(['Tea & "biscuits"', '2.5', '4', '=B2*C2']);
    expect(back.grid[4]![3]).toBe('=IF(D4>10,"yes","no")');
    expect(back.cut).toBe(false);
  });

  it('reads shared strings, booleans and deflated parts, as Excel writes them', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Data &amp; more" sheetId="1" r:id="rId3"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId3" Type="x" Target="worksheets/data.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><r><t>Ad</t></r><r><t xml:space="preserve">a </t></r><rPh><t>ignored</t></rPh></si></sst>',
      'xl/worksheets/data.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="b"><v>1</v></c></row>' +
        '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="C3"><v>3.25</v></c><c r="D3" s="1"/><c r="Z99"><v>1</v></c></row></sheetData></worksheet>',
    });
    const back = await fromXlsx(bytes, { rows: 50, cols: 10 });
    expect(back.name).toBe('Data & more');
    expect(back.grid).toEqual([['Name', 'TRUE'], [], ['Ada ', '', '3.25']]);
    expect(back.cut).toBe(true);
  });

  it('reads prefixed elements and single-quoted attributes', async () => {
    const bytes = zip(
      Object.entries({
        'xl/workbook.xml': "<x:workbook xmlns:x='m' xmlns:r='r'><x:sheets><x:sheet name='Q' sheetId='1' r:id='rId1'/></x:sheets></x:workbook>",
        'xl/_rels/workbook.xml.rels': "<Relationships><Relationship Id='rId1' Type='x' Target='worksheets/sheet1.xml'/></Relationships>",
        'xl/worksheets/sheet1.xml': "<x:worksheet xmlns:x='m'><x:sheetData><x:row r='1'><x:c r='A1'><x:v>7</x:v></x:c><x:c r='B1'><x:f>A1*2</x:f><x:v>14</x:v></x:c></x:row></x:sheetData></x:worksheet>",
      }).map(([name, s]) => ({ name, data: enc.encode(s) })),
    );
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    expect(back.name).toBe('Q');
    expect(back.grid).toEqual([['7', '=A1*2']]);
  });

  it('keeps shared formulas as formulas in every cell that shares them', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData>' +
        '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2+$A$1</f><v>3</v></c></row>' +
        '<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/><v>5</v></c></row>' +
        '<row r="3"><c r="A3"><v>3</v></c><c r="B3"><f t="shared" si="0"/><v>7</v></c></row>' +
        '</sheetData></worksheet>',
    });
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    expect(back.grid.map((r) => r[1])).toEqual(['=A1*2+$A$1', '=A2*2+$A$1', '=A3*2+$A$1']);
  });

  it('keeps text cells as text, even when they read like formulas, numbers or TRUE', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>=1+1</t></si><si><t>00123</t></si><si><t>plain</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>' +
        '<c r="D1" t="inlineStr"><is><t>TRUE</t></is></c></row></sheetData></worksheet>',
    });
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    expect(back.grid[0]).toEqual(["'=1+1", "'00123", 'plain', "'TRUE"]);
    // And they go back out as text.
    const sheet = dec.decode((await unzip(toXlsx(back.grid))).get('xl/worksheets/sheet1.xml'));
    expect(sheet).toContain('<c r="A1" t="inlineStr"><is><t xml:space="preserve">=1+1</t></is></c>');
    expect(sheet).toContain('<c r="B1" t="inlineStr"><is><t xml:space="preserve">00123</t></is></c>');
  });

  it('unpacks only the parts a sheet needs, and stops one that unpacks too far', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
      'xl/media/big.bin': 'x'.repeat(100_000),
    });
    expect([...(await unzip(bytes, (n) => n.startsWith('xl/work'))).keys()]).toEqual(['xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    await expect(unzip(bytes, () => true, 50_000)).rejects.toThrow(/too large/);
    expect((await fromXlsx(bytes, { rows: 5, cols: 5 })).grid).toEqual([['1']]);
  });

  it('finds the sheet and shared strings where the relationships say, wherever they are', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId2"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId2" Type="x/worksheet" Target="sheet1.xml"/>' +
        '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="../strings/s.xml"/></Relationships>',
      'strings/s.xml': '<sst><si><t>hello</t></si></sst>',
      'xl/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>2</v></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>9</v></c></row></sheetData></worksheet>',
    });
    expect((await fromXlsx(bytes, { rows: 5, cols: 5 })).grid).toEqual([['hello', '2']]);
  });

  it('keeps an empty shared string in its place, so later ones stay where they are', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>a</t></si><si/><si><t>b</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row></sheetData></worksheet>',
    });
    expect((await fromXlsx(bytes, { rows: 5, cols: 5 })).grid).toEqual([['a', '', 'b']]);
  });

  it('keeps Excel error values as errors, and reports cut only for cells that hold something', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" t="e"><v>#N/A</v></c><c r="B1"><f>IFERROR(A1,0)</f><v>0</v></c><c r="Z1" s="1"/></row>' +
        '<row r="2"><c r="A2" t="e"><v>#N&#x2F;A</v></c><c r="B2" t="e"><v>#null!</v></c></row>' +
        '<row r="99"><c r="A99" s="2"/></row></sheetData></worksheet>',
    });
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    expect(back.grid).toEqual([
      ['=#N/A', '=IFERROR(A1,0)'],
      ['=#N/A', '=#NULL!'],
    ]);
    const values = evaluateGrid(back.grid);
    expect(values[0]![0]).toEqual(new CellError('#N/A'));
    expect(values[0]![1]).toBe(0);
    expect(values[1]![1]).toEqual(new CellError('#NULL!'));
    expect(back.cut).toBe(false);
  });

  it('turns away a file with the same part twice', async () => {
    const bytes = zip([
      { name: 'xl/workbook.xml', data: enc.encode('<workbook/>') },
      { name: 'xl/workbook.xml', data: enc.encode('<workbook/>') },
    ]);
    await expect(unzip(bytes)).rejects.toThrow(/damaged/);
  });

  it('counts the unpacking budget across parts, not for each', async () => {
    const bytes = await deflatedZip({ 'a.xml': 'a'.repeat(30_000), 'b.xml': 'b'.repeat(30_000) });
    expect((await unzip(bytes, () => true, 70_000)).size).toBe(2);
    await expect(unzip(bytes, () => true, 50_000)).rejects.toThrow(/too large/);
    // Stored (not compressed) parts count too.
    const stored = zip([{ name: 'a.xml', data: enc.encode('a'.repeat(30_000)) }, { name: 'b.xml', data: enc.encode('b'.repeat(30_000)) }]);
    expect((await unzip(stored, () => true, 70_000)).size).toBe(2);
    await expect(unzip(stored, () => true, 50_000)).rejects.toThrow(/too large/);
    // And an import's two steps share one budget: a 30 KB workbook and a 30 KB sheet don't fit in 50 KB.
    const pad = `<!--${'p'.repeat(30_000)}-->`;
    const book = zip(
      Object.entries({
        'xl/workbook.xml': `<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>${pad}`,
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>${pad}`,
      }).map(([name, t]) => ({ name, data: enc.encode(t) })),
    );
    expect((await fromXlsx(book, { rows: 5, cols: 5 }, 70_000)).grid).toEqual([['1']]);
    await expect(fromXlsx(book, { rows: 5, cols: 5 }, 50_000)).rejects.toThrow(/too large/);
  });

  it('exports values for CSV', () => {
    expect(valuesGrid(grid)[3]).toEqual(['', '', 'Sum', '16']);
  });

  it('writes number formats as Excel styles, and reads them back', async () => {
    const grid = [['1234.5', '0.256', 'text'], ['=A1*2', '3', '']];
    const formats = { A1: '€#,##0.00', B1: '0.0%', C1: '0%', A2: '#,##0', C2: '0' };
    const bytes = toXlsx(grid, 'S', formats);
    const parts = await unzip(bytes);
    const styles = dec.decode(parts.get('xl/styles.xml')!);
    // Excel's own ids where it has one; a custom code, its currency sign quoted, from 164 up.
    expect(styles).toContain('<numFmt numFmtId="164" formatCode="0.0%"/>');
    expect(styles).toContain('<numFmt numFmtId="165" formatCode="&quot;€&quot;#,##0.00"/>');
    expect(styles).toMatch(/<xf numFmtId="3" [^>]*applyNumberFormat="1"\/>/);
    expect(dec.decode(parts.get('xl/_rels/workbook.xml.rels')!)).toContain('Target="styles.xml"');
    expect(dec.decode(parts.get('[Content_Types].xml')!)).toContain('/xl/styles.xml');
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    // Formats of empty cells aren't written; a text cell keeps its format (as in Excel).
    expect(back.formats).toEqual({ A1: '€#,##0.00', B1: '0.0%', C1: '0%', A2: '#,##0' });
    // A sheet without formats gets no styles part.
    expect((await unzip(toXlsx(grid, 'S'))).has('xl/styles.xml')).toBe(false);
  });

  it('reads number formats as Excel writes them: by id, quoted or bracketed signs, and others left out', async () => {
    const bytes = await deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://x/relationships/styles" Target="/xl/theme/../styles.xml"/></Relationships>',
      'xl/styles.xml':
        '<styleSheet><numFmts count="3"><numFmt numFmtId="170" formatCode="[$£-809]#,##0.00"/><numFmt numFmtId="171" formatCode="yyyy-mm-dd"/><numFmt numFmtId="172" formatCode="\\$#,##0"/></numFmts>' +
        '<cellStyleXfs count="1"><xf numFmtId="4"/></cellStyleXfs>' +
        '<cellXfs count="6"><xf numFmtId="0"/><xf numFmtId="4" applyNumberFormat="1"><alignment horizontal="right"/></xf><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="10"/><xf numFmtId="172"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>1</v></c><c r="B1" s="2"><v>2</v></c><c r="C1" s="3"><v>45000</v></c><c r="D1" s="4"><v>0.5</v></c><c r="E1" s="5"><v>9</v></c><c r="F1" s="0"><v>9</v></c><c r="G1" s="9"><v>9</v></c></row></sheetData></worksheet>',
    });
    const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
    expect(back.grid).toEqual([['1', '2', '45000', '0.5', '9', '9', '9']]);
    expect(back.formats).toEqual({ A1: '#,##0.00', B1: '£#,##0.00', C1: 'yyyy-mm-dd', D1: '0.00%', E1: '$#,##0' });
  });

  const withStyles = (styles: string) =>
    deflatedZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://x/relationships/styles" Target="styles.xml"/></Relationships>',
      'xl/styles.xml': styles,
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>1</v></c></row></sheetData></worksheet>',
    });

  it('reads cell formats only from the workbook\u2019s own list, not a differential format or a comment', async () => {
    const styles =
      '<styleSheet><!-- <cellXfs><xf/><xf numFmtId="10"/></cellXfs> --><numFmts count="1"><numFmt formatCode="0%" note="a>b" numFmtId="164"/></numFmts>' +
      '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>' +
      '<dxfs count="1"><dxf><numFmt numFmtId="164" formatCode="#,##0.00"/></dxf></dxfs></styleSheet>';
    expect((await fromXlsx(await withStyles(styles), { rows: 10, cols: 10 })).formats).toEqual({ A1: '0%' });
  });

  it('reads a styles part full of unclosed tags in linear time', async () => {
    const junk = (n: number) => `<styleSheet>${'<cellXfs>'.repeat(n)}<!-- ${'<numFmts>'.repeat(n)}</styleSheet>`;
    const time = async (n: number) => {
      const bytes = await withStyles(junk(n));
      const t = performance.now();
      const back = await fromXlsx(bytes, { rows: 10, cols: 10 });
      expect(back.formats ?? {}).toEqual({});
      return performance.now() - t;
    };
    // 64,000 of each would take seconds if every unclosed tag rescanned the rest.
    expect(await time(64_000)).toBeLessThan(1000);
    // Closed sections full of unclosed child tags.
    const children = (n: number) => `<styleSheet><numFmts>${'<numFmt '.repeat(n)}</numFmts><cellXfs>${'<xf '.repeat(n)}</cellXfs></styleSheet>`;
    const t = performance.now();
    expect((await fromXlsx(await withStyles(children(64_000)), { rows: 10, cols: 10 })).formats ?? {}).toEqual({});
    expect(performance.now() - t).toBeLessThan(1000);
  });
});
