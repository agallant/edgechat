import { describe, expect, it } from 'vitest';
import { renameRefs } from '../src/sheets/book';
import { display, evaluateBook, evaluateGrid, evaluateSheet, references, renameSheetRefs, sheetRef } from '../src/sheets/formula';
import { shiftFormula } from '../src/sheets/grid';
import { fromXlsxBook, toXlsxBook, unzip, valuesGrid } from '../src/sheets/xlsx';

const dec = new TextDecoder();
const shown = (g: unknown[][]) => g.map((r) => r.map((v) => display(v as never)));

describe('formulas that read another sheet', () => {
  const book = [
    { name: 'Sheet1', grid: [['=Costs!B2*2', "='My sheet'!A1+1", '=SUM(Costs!B1:B3)', '=costs!$B$2', '=Gone!A1']] },
    { name: 'Costs', grid: [['a', '1'], ['b', '2'], ['c', '=Sheet1!A1']] },
    { name: 'My sheet', grid: [['5']] },
  ];

  it('reads cells and ranges on other sheets by name, capitals aside', () => {
    const all = evaluateBook(book);
    expect(shown(all[0]!)).toEqual([['4', '6', '7', '2', '#REF!']]);
    // A formula on another sheet can read back into the first.
    expect(shown(all[1]!)).toEqual([['a', '1'], ['b', '2'], ['c', '4']]);
  });

  it('works out one sheet, reading the others only where it needs to', () => {
    expect(shown(evaluateSheet(book, 0))).toEqual([['4', '6', '7', '2', '#REF!']]);
    expect(shown(evaluateSheet(book, 2))).toEqual([['5']]);
  });

  it('finds a cycle that goes through another sheet', () => {
    const all = evaluateBook([
      { name: 'A', grid: [['=B!A1+1', '=A1']] },
      { name: 'B', grid: [['=A!A1*2', '7']] },
    ]);
    expect(shown(all[0]!)).toEqual([['#CYCLE!', '#CYCLE!']]);
    expect(shown(all[1]!)).toEqual([['#CYCLE!', '7']]);
  });

  it('reads a quoted name with an apostrophe in it, and a name in another script', () => {
    const all = evaluateBook([
      { name: 'Main', grid: [["='Bob''s list'!A1&Données!A1"]] },
      { name: "Bob's list", grid: [['x']] },
      { name: 'Données', grid: [['y']] },
    ]);
    expect(shown(all[0]!)).toEqual([['xy']]);
  });

  it('reads a cell off the edge of another sheet as empty, and a sheet name alone as a mistake', () => {
    expect(shown(evaluateBook([{ name: 'A', grid: [['=B!Z99', '=B!']] }, { name: 'B', grid: [['1']] }])[0]!)).toEqual([['', '#ERROR!']]);
    // Without other sheets, a formula that names one reads #REF!.
    expect(shown(evaluateGrid([['=Costs!A1', '=SUM(Costs!A1:A2)']]))).toEqual([['#REF!', '#REF!']]);
  });

  it('lists what a formula reads with its sheet', () => {
    expect(references("=Costs!B2+SUM('My sheet'!A1:B3)+C1")).toEqual(['Costs!B2', "'My sheet'!A1:B3", 'C1']);
  });

  it('writes a sheet name in quotes only when it needs them', () => {
    expect(['Costs', 'Q1_totals', 'Données', 'A1', 'TRUE', 'R1C1', 'My sheet', "Bob's", '2024'].map(sheetRef)).toEqual([
      'Costs',
      'Q1_totals',
      'Données',
      "'A1'",
      "'TRUE'",
      "'R1C1'",
      "'My sheet'",
      "'Bob''s'",
      "'2024'",
    ]);
  });
});

describe('renaming a sheet', () => {
  it('points formulas at the new name, leaving text in quotes and other sheets alone', () => {
    const to = (n: string) => (n.toLowerCase() === 'costs' ? 'Q1 costs' : undefined);
    expect(renameSheetRefs('=Costs!B2+costs!A1:A3+Other!A1&"Costs!B2"', to)).toBe("='Q1 costs'!B2+'Q1 costs'!A1:A3+Other!A1&\"Costs!B2\"");
    expect(renameSheetRefs("='Q1 costs'!B2", (n) => (n === 'Q1 costs' ? 'Costs' : undefined))).toBe('=Costs!B2');
    // A function or a name that only ends like the sheet's isn't touched.
    expect(renameSheetRefs('=SUM(MyCosts!A1)+COSTS(1)', to)).toBe('=SUM(MyCosts!A1)+COSTS(1)');
  });

  it('changes only the sheets with such formulas', () => {
    const a = { name: 'A', grid: [['=B!A1', 'B!A1']] };
    const c = { name: 'C', grid: [['=1+1']] };
    const out = renameRefs([a, { name: 'New', grid: [['1']] }, c], new Map([['b', 'New']]));
    expect(out[0]!.grid).toEqual([['=New!A1', 'B!A1']]);
    expect(out[2]).toBe(c);
  });
});

describe('moving a formula that reads another sheet', () => {
  it('moves the cells, not the sheet’s name', () => {
    expect(shiftFormula("=Q1!A1+'B2 x'!C3+Costs!$A$1+Données!A1", 1, 1)).toBe("=Q1!B2+'B2 x'!D4+Costs!$A$1+Données!B2");
  });

  it('drops the sheet with a reference pushed off the edge', () => {
    expect(shiftFormula('=Costs!A1:B2+1', -1, 0)).toBe('=#REF!+1');
    expect(shiftFormula("='My sheet'!A1", 0, -1)).toBe('=#REF!');
  });
});

describe('exports of formulas that read another sheet', () => {
  const book = [
    { name: 'Main', grid: [['=SUM(Costs!A1:A2)', "='a;b'!A1"]] },
    { name: 'Costs', grid: [['2'], ['3']] },
    { name: 'a;b', grid: [['9']] },
  ];

  it('stores the other sheet’s values in an Excel file, and keeps a ; in a sheet name', async () => {
    const sheet = dec.decode((await unzip(toXlsxBook(book))).get('xl/worksheets/sheet1.xml'));
    expect(sheet).toContain('<f>SUM(Costs!A1:A2)</f><v>5</v>');
    expect(sheet).toContain("<f>'a;b'!A1</f><v>9</v>");
  });

  it('writes the values in a CSV', () => {
    expect(valuesGrid(book[0]!.grid, evaluateSheet(book, 0))).toEqual([['5', '9']]);
  });
});

describe('review fixes for formulas that read another sheet', () => {
  it('moves a reference after a sheet name that starts like a cell, keeping the whole name', () => {
    expect(shiftFormula('=Q1.2024!B2', 0, 1)).toBe('=Q1.2024!B3');
    expect(shiftFormula('=Q1é!B2+A1', 1, 0)).toBe('=Q1é!C2+B1');
    expect(shiftFormula('=SUM(Q1.2024!B2:B4)', 0, 2)).toBe('=SUM(Q1.2024!B4:B6)');
    // A cell is still a cell, and a function still a function.
    expect(shiftFormula('=Q1+SUM(A1)', 0, 1)).toBe('=Q2+SUM(A2)');
  });

  it('reads a cell of a sheet whose rows are uneven', () => {
    const pages = [
      { name: 'Sheet1', grid: [['=Costs!B2']] },
      { name: 'Costs', grid: [['Header'], ['x', '7']] },
    ];
    expect(evaluateSheet(pages, 0)[0]![0]).toBe(7);
  });

  it('points formulas at a sheet whose name had to change in the Excel file', async () => {
    const bytes = toXlsxBook([
      { name: 'Sheet1', grid: [["='Plan\uFFFE'!A1"]] },
      { name: 'Plan\uFFFE', grid: [['7']] },
    ]);
    const { sheets } = await fromXlsxBook(bytes, { rows: 10, cols: 10 }, 20);
    expect(sheets.map((s) => s.name)).toEqual(['Sheet1', 'Plan']);
    expect(sheets[0]!.grid[0]![0]).toBe('=Plan!A1');
    expect(evaluateSheet(sheets, 0)[0]![0]).toBe(7);
  });
});
