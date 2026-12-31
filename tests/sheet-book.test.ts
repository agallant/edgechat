import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createDoc, duplicate } from '../src/artifacts/artifacts';
import { getArtifact, MAX_CONTENT, parseArtifacts, toExport } from '../src/artifacts/store';
import { cleanSheets, fitName, freshName, importNotice, MAX_SHEETS, nameProblem, namesInExport, pagesOf, storedOf } from '../src/sheets/book';
import { fromXlsx, fromXlsxBook, toXlsxBook, zip } from '../src/sheets/xlsx';

const enc = new TextEncoder();

describe('sheets in a file', () => {
  it('reads a file from before tabs as one sheet, and stores one sheet as before', () => {
    const pages = pagesOf({ content: 'a,1\nb,2', formats: { B1: '0%' } });
    expect(pages).toEqual([{ name: 'Sheet1', grid: [['a', '1'], ['b', '2']], formats: { B1: '0%' } }]);
    expect(storedOf(pages)).toEqual({ content: 'a,1\nb,2', formats: { B1: '0%' }, sheetName: undefined, moreSheets: undefined });
  });

  it('keeps every sheet with its name and formats', () => {
    const stored = storedOf([
      { name: 'Plan', grid: [['x', '']] },
      { name: 'Costs', grid: [['1'], ['']], formats: { A1: '$#,##0.00' } },
      { name: 'Empty', grid: [] },
    ]);
    expect(stored).toEqual({
      content: 'x',
      formats: undefined,
      sheetName: 'Plan',
      moreSheets: [{ name: 'Costs', content: '1', formats: { A1: '$#,##0.00' } }, { name: 'Empty', content: '' }],
    });
    expect(pagesOf(stored).map((p) => p.name)).toEqual(['Plan', 'Costs', 'Empty']);
  });

  it('checks names as Excel does', () => {
    expect(nameProblem('Costs', ['Plan'])).toBeNull();
    expect(nameProblem('  ', [])).toMatch(/needs a name/);
    expect(nameProblem('a'.repeat(32), [])).toMatch(/31/);
    expect(nameProblem('Q1/Q2', [])).toMatch(/can’t have/);
    expect(nameProblem("'x", [])).toMatch(/apostrophe/);
    expect(nameProblem('plan', ['Plan'])).toMatch(/Another sheet/);
    expect(freshName(['Sheet1', 'Sheet3'])).toBe('Sheet4');
    expect(freshName(['Sheet1'])).toBe('Sheet2');
    expect(fitName('Q1/Q2: [draft]', [])).toBe('Q1 Q2 draft');
    expect(fitName('Plan', ['plan'])).toBe('Plan 2');
    expect(fitName("''", [])).toBe('Sheet1');
  });

  it('keeps only well-formed sheets from a backup', () => {
    const more = [
      { name: 'Costs', content: '1', formats: { A1: '0%', ZZZ1: '0%' } },
      { name: 'costs', content: '2' },
      { name: 'Bad:name', content: '3' },
      { name: 'NoContent' },
      'junk',
      ...Array.from({ length: 30 }, (_, i) => ({ name: `S${i}`, content: '' })),
    ];
    const out = cleanSheets('Plan', more);
    expect(out.sheetName).toBe('Plan');
    expect(out.moreSheets!.slice(0, 2)).toEqual([{ name: 'Costs', content: '1', formats: { A1: '0%' } }, { name: 'S0', content: '' }]);
    expect(out.moreSheets!.length).toBe(MAX_SHEETS - 1);
    expect(cleanSheets('a/b', undefined)).toEqual({});
  });

  it('goes through a backup and a duplicate, and counts every sheet toward the size limit', async () => {
    const a = await createDoc('Book', 'x', 'sheet', { sheetName: 'Plan', moreSheets: [{ name: 'Costs', content: '1' }] });
    const back = parseArtifacts([toExport((await getArtifact(a.id))!)]);
    expect(back[0]).toMatchObject({ sheetName: 'Plan', moreSheets: [{ name: 'Costs', content: '1' }] });
    const copy = await duplicate(a.id);
    expect(await getArtifact(copy!.id)).toMatchObject({ sheetName: 'Plan', moreSheets: [{ name: 'Costs', content: '1' }] });
    const big = 'x'.repeat(MAX_CONTENT / 2 + 10);
    expect(parseArtifacts([{ ...toExport(a), content: big, moreSheets: [{ name: 'B', content: big }] }])).toEqual([]);
    await expect(createDoc('Big', big, 'sheet', { moreSheets: [{ name: 'B', content: big }] })).rejects.toThrow(/too large/);
    // A document never takes sheets.
    const doc = await createDoc('Notes', 'x', 'doc', { moreSheets: [{ name: 'B', content: '1' }] });
    expect((await getArtifact(doc.id))?.moreSheets).toBeUndefined();
  });

  it('writes and reads every sheet of an Excel file', async () => {
    const bytes = toXlsxBook([
      { name: 'Plan', grid: [['a', '=B1'], ['', '']] },
      { name: 'Costs', grid: [['12.5']], formats: { A1: '0.00' } },
      { name: 'plan', grid: [['dup']] },
    ]);
    const { sheets, cut, more } = await fromXlsxBook(bytes, { rows: 10, cols: 10 }, 20);
    expect({ cut, more }).toEqual({ cut: false, more: false });
    expect(sheets).toEqual([
      { name: 'Plan', grid: [['a', '=B1']] },
      { name: 'Costs', grid: [['12.5']], formats: { A1: '0.00' } },
      { name: 'plan 2', grid: [['dup']] },
    ]);
    const first = await fromXlsxBook(bytes, { rows: 10, cols: 10 }, 2);
    expect({ n: first.sheets.length, cut: first.cut, more: first.more }).toEqual({ n: 2, cut: false, more: true });
    // The one-sheet reader still takes the first, and isn't cut for the others.
    expect(await fromXlsx(bytes, { rows: 10, cols: 10 })).toMatchObject({ name: 'Plan', cut: false });
  });

  it('passes over a chart sheet', async () => {
    const bytes = zip(
      Object.entries({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Chart" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels':
          '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>',
      }).map(([name, s]) => ({ name, data: enc.encode(s) })),
    );
    const { sheets } = await fromXlsxBook(bytes, { rows: 10, cols: 10 }, 20);
    expect(sheets).toEqual([{ name: 'Data', grid: [['7']] }]);
  });
});

describe('review fixes for several sheets', () => {
  it('says what was left out of an import, and nothing when all of it came in', () => {
    expect(importNotice('Budget', false)).toBeNull();
    expect(importNotice('Budget', false, { beyond: false, unread: 0 })).toBeNull();
    expect(importNotice('Budget', true)).toMatch(/^In “Budget”, there was more than a sheet here holds/);
    expect(importNotice('Budget', false, { beyond: true, unread: 0 })).toMatch(/up to 20 sheets here, so the sheets after the 20th were left out/);
    expect(importNotice('Budget', true, { beyond: false, unread: 2 })).toMatch(/first rows and columns were imported; 2 sheets couldn’t be read from the file and were left out\.$/);
  });

  it('counts a listed worksheet the file doesn’t have as not read', async () => {
    const bytes = zip(
      Object.entries({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Gone" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/><sheet name="Lost" sheetId="3" r:id="rId9"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels':
          '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>',
      }).map(([name, s]) => ({ name, data: enc.encode(s) })),
    );
    const { sheets, unread, more } = await fromXlsxBook(bytes, { rows: 10, cols: 10 }, 20);
    expect(sheets).toEqual([{ name: 'Data', grid: [['7']] }]);
    expect({ unread, more }).toEqual({ unread: 2, more: false });
  });

  it('keeps sheet names apart in an Excel file when one has a character the file can’t hold', async () => {
    const { sheets } = await fromXlsxBook(
      toXlsxBook([
        { name: 'Plan', grid: [['1']] },
        { name: 'Plan\u0001', grid: [['2']] },
        { name: '\u0002', grid: [['3']] },
      ]),
      { rows: 10, cols: 10 },
      20,
    );
    expect(sheets.map((s) => s.name)).toEqual(['Plan', 'Plan 2', 'Sheet1']);
    // A backup can't bring such a name in, nor can a file's sheet keep one.
    expect(nameProblem('Plan\u0001', [])).toMatch(/control characters/);
    expect(fitName('Q1\u0007totals', [])).toBe('Q1 totals');
  });

  it('writes each sheet out once, until its grid changes', () => {
    const big = { name: 'Big', grid: [['1', '2']] };
    expect(storedOf([{ name: 'A', grid: [['x']] }, big]).moreSheets![0]!.content).toBe('1,2');
    // Grids are replaced, never changed in place; changing one in place here shows that the same
    // grid isn't written out again: its text is the one kept from before.
    big.grid[0]![0] = '9';
    const again = storedOf([{ name: 'A', grid: [['y']] }, big]);
    expect(again.moreSheets![0]!.content).toBe('1,2');
    expect(again.content).toBe('y');
    // A new grid is written out.
    expect(storedOf([{ name: 'A', grid: [['y']] }, { ...big, grid: [['9', '2']] }]).moreSheets![0]!.content).toBe('9,2');
  });

  it('writes no sheet out again after reopening a file and changing only formats', () => {
    const pages = pagesOf({ content: 'a,b', moreSheets: [{ name: 'B', content: '1,2' }] });
    // Changing the grids in place shows whether they're written out: the text kept from the
    // stored file comes back instead, so nothing was serialized.
    pages[0]!.grid[0]![0] = 'z';
    pages[1]!.grid[0]![0] = '9';
    const stored = storedOf(pages.map((p) => ({ ...p, formats: { A1: '0.00' } })));
    expect(stored.content).toBe('a,b');
    expect(stored.moreSheets![0]!.content).toBe('1,2');
  });

  it('names a lone sheet in exports when it has a name of its own', () => {
    expect(namesInExport([{ name: 'Sheet1' }])).toBe(false);
    expect(namesInExport([{ name: 'Costs' }])).toBe(true);
    expect(namesInExport([{ name: 'Sheet1' }, { name: 'Sheet2' }])).toBe(true);
  });
});
