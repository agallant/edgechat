import { describe, expect, it } from 'vitest';
import { CellError, display, evaluateCells, evaluateGrid, evaluateSheet, formatNumber, literal, parseFormula, references } from '../src/sheets/formula';
import { colName, detectSeparator, padGrid, parseCsv, parseRef, readCsv, shiftFormula, toCsv, trimGrid, type Grid } from '../src/sheets/grid';

/** Values of one formula column, given rows above it. */
function calc(cells: Record<string, string>): (ref: string) => string {
  const g: Grid = padGrid([], 12, 6);
  for (const [ref, raw] of Object.entries(cells)) {
    const p = parseRef(ref)!;
    g[p.r]![p.c] = raw;
  }
  const v = evaluateGrid(g);
  return (ref) => {
    const p = parseRef(ref)!;
    return display(v[p.r]![p.c]!);
  };
}

describe('the grid', () => {
  it('names columns and cells', () => {
    expect([0, 25, 26, 51, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA']);
    expect(parseRef('B12')).toEqual({ c: 1, r: 11 });
    expect(parseRef('$aa$3')).toEqual({ c: 26, r: 2 });
    expect(parseRef('A0')).toBeNull();
  });

  it('reads and writes CSV, quotes and all', () => {
    const g = parseCsv('name,note\r\n"Smith, J","said ""hi""\nthen left"\nx,\n');
    expect(g).toEqual([
      ['name', 'note'],
      ['Smith, J', 'said "hi"\nthen left'],
      ['x', ''],
    ]);
    expect(parseCsv(toCsv(g))).toEqual(g);
  });

  it('reads files from elsewhere with their own separator, counted outside quotes', () => {
    const read = (t: string) => readCsv(t, detectSeparator(t)).grid;
    expect(read('a;b\n1,5;2')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ]);
    expect(read('a\tb\n1\t2')[1]).toEqual(['1', '2']);
    // Semicolons inside a quoted field don't make it a semicolon file.
    expect(read('"x;y;z",b\n1,2')).toEqual([
      ['x;y;z', 'b'],
      ['1', '2'],
    ]);
    // A quote inside a cell is text, as readCsv reads it, so it doesn't hide what follows.
    expect(read('Width 5";Height\n1;2')).toEqual([
      ['Width 5"', 'Height'],
      ['1', '2'],
    ]);
    expect(detectSeparator('\uFEFF"x;y;z",b')).toBe(',');
  });

  it('reopens a saved sheet with the same cells, whatever separators its text holds', () => {
    const g = [
      ['a;b;c', 'x'],
      ['1\t2\t3', 'y'],
    ];
    expect(parseCsv(toCsv(g))).toEqual(g);
  });

  it('keeps no more of a file than a sheet holds, and says so', () => {
    const wide = Array.from({ length: 5 }, (_, i) => `r${i},` + 'v,'.repeat(10) + 'end').join('\n');
    const { grid, cut } = readCsv(wide, ',', { rows: 3, cols: 4 });
    expect(grid).toHaveLength(3);
    expect(grid.every((r) => r.length === 4)).toBe(true);
    expect(cut).toBe(true);
    expect(readCsv('a,b\n1,2\n\n', ',', { rows: 2, cols: 2 })).toEqual({ grid: [['a', 'b'], ['1', '2']], cut: false });
    // Empty cells past the last column kept aren't data left out.
    expect(readCsv('a,b,,\n', ',', { rows: 5, cols: 2 }).cut).toBe(false);
  });

  it('trims empty edges and pads to a size', () => {
    expect(trimGrid([['a', '', ''], ['', 'b', ''], ['', '', '']])).toEqual([
      ['a', ''],
      ['', 'b'],
    ]);
    const p = padGrid([['1']], 3, 2);
    expect(p).toEqual([
      ['1', ''],
      ['', ''],
      ['', ''],
    ]);
  });
});

describe('values', () => {
  it('reads numbers, percentages and booleans as typed', () => {
    expect(literal('42')).toBe(42);
    expect(literal('-1,234.5')).toBe(-1234.5);
    expect(literal('12%')).toBe(0.12);
    expect(literal('1e3')).toBe(1000);
    expect(literal('true')).toBe(true);
    expect(literal('12 apples')).toBe('12 apples');
    expect(literal('1,23')).toBe('1,23');
    expect(literal('')).toBeNull();
  });

  it('shows numbers without float noise', () => {
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatNumber(1 / 3)).toBe('0.3333333333');
    expect(formatNumber(1e20)).toBe('1e+20');
  });
});

describe('formulas', () => {
  it('follows Excel precedence', () => {
    const v = calc({ A1: '=1+2*3', A2: '=-2^2', A3: '=(1+2)*3', A4: '=2^3^2', A5: '=50%*10', A6: '="a"&1+1', A7: '=1+1=2' });
    expect(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'].map(v)).toEqual(['7', '4', '9', '64', '5', 'a2', 'TRUE']);
  });

  it('reads cells and ranges, and sums', () => {
    const v = calc({ A1: '10', A2: '20', A3: 'thirty', A4: '=SUM(A1:A3)', A5: '=AVERAGE(A1:A2)', A6: '=COUNT(A1:A4)', A7: '=COUNTA(A1:A3)', B1: '=A1*2', B2: '=B1+$A$2' });
    expect(['A4', 'A5', 'A6', 'A7', 'B1', 'B2'].map(v)).toEqual(['30', '15', '3', '3', '20', '40']);
  });

  it('has the everyday functions', () => {
    const v = calc({
      A1: '3',
      A2: '1',
      A3: '2',
      B1: '=MIN(A1:A3)',
      B2: '=MAX(A1:A3)',
      B3: '=MEDIAN(A1:A3)',
      B4: '=ROUND(2.345,2)',
      B5: '=ROUND(1.005,2)',
      B6: '=ROUNDDOWN(-2.7)',
      B7: '=MOD(-7,3)',
      B8: '=IF(A1>2,"big","small")',
      B9: '=AND(A1>2,A2<2)',
      B10: '=UPPER(LEFT("hello",2))&MID("abcdef",2,3)',
      B11: '=LEN("héllo")',
      B12: '=PRODUCT(A1:A3)',
    });
    expect(['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12'].map(v)).toEqual([
      '1',
      '3',
      '2',
      '2.35',
      '1.01',
      '-2',
      '2',
      'big',
      'TRUE',
      'HEbcd',
      '5',
      '6',
    ]);
  });

  it('counts and sums by a condition', () => {
    const v = calc({
      A1: 'apple',
      A2: 'pear',
      A3: 'apple',
      A4: 'Apricot',
      B1: '1',
      B2: '2',
      B3: '3',
      B4: '4',
      C1: '=SUMIF(A1:A4,"apple",B1:B4)',
      C2: '=COUNTIF(B1:B4,">2")',
      C3: '=COUNTIF(A1:A4,"ap*")',
      C4: '=AVERAGEIF(B1:B4,"<>2")',
      C5: '=COUNTIF(A1:A4,"<>apple")',
    });
    expect(['C1', 'C2', 'C3', 'C4', 'C5'].map(v)).toEqual(['4', '2', '3', '2.666666667', '2']);
  });

  it('looks things up', () => {
    const v = calc({
      A1: 'apple',
      B1: '1.2',
      A2: 'pear',
      B2: '0.8',
      A3: '0',
      A4: '10',
      A5: '20',
      B3: 'low',
      B4: 'mid',
      B5: 'high',
      C1: '=VLOOKUP("pear",A1:B2,2,FALSE)',
      C2: '=VLOOKUP(15,A3:B5,2)',
      C3: '=VLOOKUP("plum",A1:B2,2,FALSE)',
      C4: '=VLOOKUP("pear",A1:B2,3,FALSE)',
      C5: '=IFERROR(VLOOKUP("plum",A1:B2,2,FALSE),"none")',
    });
    expect(['C1', 'C2', 'C3', 'C4', 'C5'].map(v)).toEqual(['0.8', 'mid', '#N/A', '#REF!', 'none']);
  });

  it('shows errors, and passes them on', () => {
    const v = calc({
      A1: '=1/0',
      A2: '=A1+1',
      A3: '=FOO(1)',
      A4: '="a"*2',
      A5: '=SUM(1,',
      A6: '=B6',
      B6: '=A6',
      A7: '=A7+1',
      A8: '=IF(TRUE,1,1/0)',
      A9: '=SQRT(-1)',
      A10: '=nonsense',
    });
    expect(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'B6', 'A7', 'A8', 'A9', 'A10'].map(v)).toEqual([
      '#DIV/0!',
      '#DIV/0!',
      '#NAME?',
      '#VALUE!',
      '#ERROR!',
      '#CYCLE!',
      '#CYCLE!',
      '#CYCLE!',
      '1',
      '#NUM!',
      '#NAME?',
    ]);
  });

  it('accepts semicolons between arguments, and lists what a formula reads', () => {
    expect(calc({ A1: '=SUM(1;2;3)' })('A1')).toBe('6');
    expect(references('=SUM(A1:B2)+C3*$D$4')).toEqual(['A1:B2', 'C3', 'D4']);
    expect(() => parseFormula('1+')).toThrow();
  });
});

describe('formulas, at the edges', () => {
  it('matches wildcards in steps bounded by the lengths, ~ taking * and ? as written', () => {
    // calc works the sheet out at once, so the time is taken around it.
    const start = performance.now();
    const v = calc({
      A1: 'a'.repeat(34),
      A2: 'what?',
      A3: 'whats',
      B1: `=COUNTIF(A1,"${'a*'.repeat(12)}b")`,
      B2: '=COUNTIF(A1:A3,"wh*")',
      B3: '=COUNTIF(A1:A3,"what~?")',
      B4: '=COUNTIF(A1:A3,"WHAT?")',
      B5: `=COUNTIF(A1,"${'a*'.repeat(12)}")`,
    });
    const took = performance.now() - start;
    expect(['B1', 'B2', 'B3', 'B4', 'B5'].map(v)).toEqual(['0', '2', '1', '2', '1']);
    expect(took).toBeLessThan(200);
  });

  it('skips text and booleans in a cell given alone to SUM, as in a range, but reads text typed in', () => {
    const v = calc({ A1: 'label', A2: 'TRUE', B1: '=SUM(A1,1)', B2: '=SUM(A1:A1,1)', B3: '=SUM(A2,1)', B4: '=SUM("2",1)', B5: '=AVERAGE(A1,4)' });
    expect(['B1', 'B2', 'B3', 'B4', 'B5'].map(v)).toEqual(['1', '1', '1', '3', '4']);
  });

  it('rounds up and down in the direction asked, even for values close to a whole number', () => {
    const v = calc({
      A1: '=ROUNDUP(0.0000000001,0)',
      A2: '=ROUNDDOWN(0.9999999999,0)',
      A3: '=ROUND(1.005,2)',
      A4: '=ROUNDUP(-1.2,0)',
      A5: '=ROUNDDOWN(2.675,2)',
    });
    expect(['A1', 'A2', 'A3', 'A4', 'A5'].map(v)).toEqual(['1', '0', '1.01', '-2', '2.67']);
  });

  it('rounds at 15 significant digits first, as Excel does, so float noise from arithmetic does not tip it', () => {
    const v = calc({
      A1: '=ROUNDUP(1.1*1.1,2)',
      A2: '=ROUNDUP(0.1+0.2,1)',
      A3: '=ROUNDDOWN(0.3*3,1)',
      A4: '=ROUNDUP(1+1E-14,0)',
      A5: '=ROUNDDOWN(1-1E-14,0)',
    });
    expect(['A1', 'A2', 'A3', 'A4', 'A5'].map(v)).toEqual(['1.21', '0.3', '0.9', '2', '0']);
  });

  it('averages only the numbers picked, and shows an error among them', () => {
    const v = calc({ A1: 'x', A2: 'x', A3: 'y', B1: '10', B2: '', B3: '=1/0', C1: '=AVERAGEIF(A1:A2,"x",B1:B2)', C2: '=SUMIF(A1:A3,"x",B1:B3)', C3: '=SUMIF(A1:A3,"y",B1:B3)', C4: '=AVERAGEIF(A1:A2,"z",B1:B2)' });
    expect(['C1', 'C2', 'C3', 'C4'].map(v)).toEqual(['10', '10', '#DIV/0!', '#DIV/0!']);
  });

  it('shows #CYCLE! in every cell of a cycle, even one IFERROR would catch', () => {
    const v = calc({ A1: '=IFERROR(B1,1)', B1: '=A1', C1: '=A1+1', D1: '=IFERROR(C1,5)' });
    expect(['A1', 'B1', 'C1'].map(v)).toEqual(['#CYCLE!', '#CYCLE!', '#CYCLE!']);
    // A cell outside the cycle that reads it can still catch the error.
    expect(v('D1')).toBe('5');
  });

  it('shows #CYCLE! in every cell of a cycle hundreds of cells long, even inside IFERROR', () => {
    // 400 cells down column A, each reading the next, the last reading A1; B1 reads the ring from outside.
    const grid = Array.from({ length: 400 }, (_, r) => [`=IFERROR(A${r === 399 ? 1 : r + 2},0)+1`, r === 0 ? '=IFERROR(A1,5)' : '']);
    const values = evaluateSheet([{ name: 'Sheet1', grid }], 0);
    expect(values.filter((row) => !(row[0] instanceof CellError && row[0].code === '#CYCLE!'))).toEqual([]);
    expect(values[0]![1]).toBe(5);
  });

  it('shows #CYCLE! in every cell of overlapping cycles, however deep, even inside IFERROR', () => {
    const grid = Array.from({ length: 202 }, (_, r) => [
      r === 0 ? '=IFERROR(A2,0)+1' : r < 199 ? `=A${r + 2}+1` : r === 199 ? '=SUM(A201,A202)' : r === 200 ? '=A200+1' : '=IFERROR(A1,0)+1',
    ]);
    const pages = [{ name: 'Sheet1', grid }];
    const values = evaluateSheet(pages, 0);
    expect(values.filter((row) => !(row[0] instanceof CellError && row[0].code === '#CYCLE!'))).toEqual([]);
    expect(evaluateCells(pages, 0, [{ c: 0, r: 201 }])).toEqual([values[201]![0]]);
  });

  it('counts a formula that can read itself as a cycle, whichever way its IF goes, as Excel does', () => {
    const v = calc({ A1: '=IF(TRUE,1,A1)', B1: '=IF(FALSE,B1,2)', C1: '=IF(TRUE,1,D1)', D1: '=C1' });
    expect(['A1', 'B1', 'C1', 'D1'].map(v)).toEqual(['#CYCLE!', '#CYCLE!', '#CYCLE!', '#CYCLE!']);
  });

  it('shows one cell error, not a broken sheet, for a formula too long to work out', () => {
    const long = Array(12000).fill('1').join('+');
    const values = evaluateSheet([{ name: 'Sheet1', grid: [[`=${long}`, `=IF(TRUE,1,${long})`, '=A1']] }], 0);
    expect(values[0]![0]).toBeInstanceOf(CellError);
    expect(values[0]![1]).toBe(1);
    expect(values[0]![2]).toBeInstanceOf(CellError);
  });

  it('works out nothing that only an untaken IF branch or an unused IFERROR fallback reads', () => {
    // 200 big sums on Work, read only by branches not taken from S.
    const data = Array.from({ length: 1000 }, () => Array<string>(52).fill('1'));
    const work = Array.from({ length: 200 }, () => ['=SUM(Data!A1:AZ1000)']);
    const s = [['=IF(TRUE,1,SUM(Work!A1:A200))', '=IFERROR(2,SUM(Work!A1:A200))', '=IF(FALSE,SUM(Work!A1:A200),3)']];
    const pages = [{ name: 'S', grid: s }, { name: 'Work', grid: work }, { name: 'Data', grid: data }];
    const started = performance.now();
    expect(evaluateSheet(pages, 0)[0]).toEqual([1, 2, 3]);
    expect(evaluateCells(pages, 0, [{ c: 0, r: 0 }])).toEqual([1]);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it('works out a long chain read through a branch taken, however deep', () => {
    // A1 takes its IF branch into a chain 3000 deep down column B.
    const grid = Array.from({ length: 3000 }, (_, r) => [r === 0 ? '=IF(TRUE,B1,0)' : '', r === 2999 ? '1' : `=B${r + 2}+1`]);
    const pages = [{ name: 'Sheet1', grid }];
    expect(evaluateCells(pages, 0, [{ c: 0, r: 0 }])).toEqual([3000]);
    expect(evaluateSheet(pages, 0)[0]![0]).toBe(3000);
  });

  it('gives the same in a preview as in the sheet for a chain of long formulas through branches taken', () => {
    // B2:B400 each read the cell above through IF, with 100 +0 terms: deep in JavaScript well before 200 cells.
    const zeros = Array(100).fill('0').join('+');
    const grid = Array.from({ length: 400 }, (_, r) => ['', r === 0 ? '1' : `=IF(TRUE,B${r}+${zeros},0)+1`, r === 399 ? '=B400' : '']);
    const pages = [{ name: 'Sheet1', grid }];
    expect(evaluateCells(pages, 0, [{ c: 2, r: 399 }])).toEqual([400]);
    expect(evaluateSheet(pages, 0)[399]![2]).toBe(400);
  });

  it("doesn't work out what a call it turns down would have read", () => {
    const data = Array.from({ length: 1000 }, () => Array<string>(52).fill('1'));
    const work = Array.from({ length: 100 }, () => ['=SUM(Data!A1:AZ1000)']);
    const s = [['=NOPE(SUM(Work!A1:A100))', '=PI(SUM(Work!A1:A100))', '=NOPE(C1)', '=D1']];
    const pages = [{ name: 'S', grid: s }, { name: 'Work', grid: work }, { name: 'Data', grid: data }];
    const started = performance.now();
    const [a, b, c] = evaluateCells(pages, 0, [{ c: 0, r: 0 }, { c: 1, r: 0 }, { c: 2, r: 0 }]);
    expect(performance.now() - started).toBeLessThan(200);
    expect([a, b]).toEqual([new CellError('#NAME?'), new CellError('#ERROR!')]);
    // Still a cycle, as what it names counts for that whatever it reads.
    expect(c).toEqual(new CellError('#CYCLE!'));
  });

  it('keeps running counts over formula cells quick, however many', () => {
    // 16 columns of 1000, each cell counting the formulas above it: ranges over 8 million formula cells in all.
    const cols = 'ABCDEFGHIJKLMNOP';
    const grid = Array.from({ length: 1000 }, (_, r) => [...cols].map((c) => (r === 0 ? '=1' : `=COUNT(${c}$1:${c}${r})`)));
    const pages = [{ name: 'S', grid }];
    let started = performance.now();
    const all = evaluateSheet(pages, 0);
    expect(all[999]).toEqual(Array(16).fill(999));
    expect(performance.now() - started).toBeLessThan(1500);
    started = performance.now();
    expect(evaluateCells(pages, 0, [{ c: 15, r: 999 }])).toEqual([999]);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('goes on from where it was when a long chain reads a branch taken at each step, either way round', () => {
    const n = 5000;
    // Down: A(r) reads the one above and B(r) through IF. Up: A(r) reads the one below.
    const down = Array.from({ length: n }, (_, r) => [r === 0 ? '=IF(TRUE,B1,0)' : `=A${r}+IF(TRUE,B${r + 1},0)`, '=1']);
    const up = Array.from({ length: n }, (_, r) => [r === n - 1 ? `=IF(TRUE,B${n},0)` : `=A${r + 2}+IF(TRUE,B${r + 1},0)`, '=1']);
    let started = performance.now();
    expect(evaluateCells([{ name: 'S', grid: down }], 0, [{ c: 0, r: n - 1 }])).toEqual([n]);
    expect(evaluateSheet([{ name: 'S', grid: up }], 0)[0]![0]).toBe(n);
    expect(evaluateCells([{ name: 'S', grid: up }], 0, [{ c: 0, r: 0 }])).toEqual([n]);
    expect(performance.now() - started).toBeLessThan(400);
    started = performance.now();
    expect(evaluateSheet([{ name: 'S', grid: down }], 0)[n - 1]![0]).toBe(n);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('works out a range of formulas behind a branch taken all at once, not once per cell', () => {
    // 5000 formula cells behind IF and IFERROR fallbacks; in column B each reads the one below it.
    const data = Array.from({ length: 1000 }, (_, r) => ['=1', r === 999 ? '=1' : `=B${r + 2}+1`, '=A1*2', `=C${r + 1}+B${r + 1}`, '=1']);
    const s = [['=IF(TRUE,SUM(Data!A1:E1000),0)', '=IFERROR(1/0,SUM(Data!B1:B1000))', '=IF(FALSE,0,COUNT(Data!A1:E1000))']];
    const pages = [{ name: 'S', grid: s }, { name: 'Data', grid: data }];
    const b = (1000 * 1001) / 2;
    const started = performance.now();
    expect(evaluateSheet(pages, 0)[0]).toEqual([1000 + b + 2000 + (2000 + b) + 1000, b, 5000]);
    expect(evaluateCells(pages, 0, [{ c: 0, r: 0 }])).toEqual([1000 + b + 2000 + (2000 + b) + 1000]);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it('keeps what a branch taken has worked out while it waits for the chains it reads', () => {
    // A taken branch with a 52,000-cell sum, then 200 chains 250 deep that aren't ready.
    const data = Array.from({ length: 1000 }, () => Array<string>(52).fill('1'));
    const L = (c: number) => (c < 26 ? '' : 'A') + String.fromCharCode(65 + (c % 26));
    const s = Array.from({ length: 1000 }, (_, r) => Array.from({ length: 52 }, (_, c) => (c >= 50 ? '' : r % 250 === 249 ? '1' : `=${L(c)}${r + 2}+1`)));
    const roots: string[] = [];
    for (let c = 0; c < 50; c++) for (let k = 0; k < 4; k++) roots.push(`${L(c)}${k * 250 + 1}`);
    s[0]![51] = `=IF(TRUE,SUM(Data!A1:AZ1000)+${roots.join('+')},0)`;
    const pages = [{ name: 'S', grid: s }, { name: 'Data', grid: data }];
    const started = performance.now();
    expect(evaluateCells(pages, 0, [{ c: 51, r: 0 }])).toEqual([52000 + 200 * 250]);
    expect(performance.now() - started).toBeLessThan(450);
  });

  it('works out a big range read alongside many deep chains once, not once per chain', () => {
    // 200 chains 250 deep on S (four to a column), all read by S!AZ1 with a 104,000-cell sum on Data.
    const data = Array.from({ length: 2000 }, () => Array<string>(52).fill('1'));
    const L = (c: number) => (c < 26 ? '' : 'A') + String.fromCharCode(65 + (c % 26));
    const s = Array.from({ length: 1000 }, (_, r) => Array.from({ length: 52 }, (_, c) => (c >= 50 ? '' : r % 250 === 249 ? '1' : `=${L(c)}${r + 2}+1`)));
    const roots: string[] = [];
    for (let c = 0; c < 50; c++) for (let k = 0; k < 4; k++) roots.push(`${L(c)}${k * 250 + 1}`);
    s[0]![51] = `=SUM(Data!A1:AZ2000)+${roots.join('+')}`;
    const pages = [{ name: 'S', grid: s }, { name: 'Data', grid: data }];
    const started = performance.now();
    expect(evaluateCells(pages, 0, [{ c: 51, r: 0 }])).toEqual([104000 + 200 * 250]);
    expect(performance.now() - started).toBeLessThan(700);
  });

  it('finds a long cycle in one go round, whatever its length', () => {
    for (const n of [4000, 4001]) {
      const grid = Array.from({ length: n }, (_, r) => [`=A${r === n - 1 ? 1 : r + 2}+1`]);
      const started = performance.now();
      const values = evaluateSheet([{ name: 'Sheet1', grid }], 0);
      expect(values.every((row) => row[0] instanceof CellError && row[0].code === '#CYCLE!')).toBe(true);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  it('drops the fraction of a VLOOKUP column, as Excel does', () => {
    const v = calc({ A1: '1', B1: '10', C1: '=VLOOKUP(1,A1:B1,1.5,FALSE)', C2: '=VLOOKUP(1,A1:B1,2.9,FALSE)', C3: '=VLOOKUP(1,A1:B1,0.5,FALSE)' });
    expect(['C1', 'C2', 'C3'].map(v)).toEqual(['1', '10', '#REF!']);
  });

  it('keeps text marked with an apostrophe as text', () => {
    expect(literal("'=1+1")).toBe('=1+1');
    expect(literal("'00123")).toBe('00123');
    expect(literal("'TRUE")).toBe('TRUE');
    const v = calc({ A1: "'=1+1", A2: "'5", B1: '=A1', B2: '=SUM(A2,1)', B3: '=A2+1' });
    expect(['A1', 'B1', 'B2', 'B3'].map(v)).toEqual(['=1+1', '=1+1', '1', '6']);
  });

  it('moves a formula as a copy does, $ parts staying', () => {
    expect(shiftFormula('=A1*2+$B$1+B$2+"A1"', 1, 2)).toBe('=B3*2+$B$1+C$2+"A1"');
    expect(shiftFormula('=A1', -1, 0)).toBe('=#REF!');
  });

  it('loses a moved range whole when an end goes off the sheet', () => {
    expect(shiftFormula('=SUM(A2:A3)', 0, -1)).toBe('=SUM(A1:A2)');
    expect(shiftFormula('=SUM(A1:A3)+1', 0, -1)).toBe('=SUM(#REF!)+1');
    expect(shiftFormula('=SUM(B1:A1)', -1, 0)).toBe('=SUM(#REF!)');
    expect(shiftFormula('=SUM(A999:A1000)', 0, 1)).toBe('=SUM(#REF!)');
  });

  it('reads an error written in a formula, only where it is worked out', () => {
    const v = calc({
      B1: shiftFormula('=IF(TRUE,1,A1)', 0, -1),
      B2: '=IF(FALSE,1,#REF!)',
      B3: '=IFERROR(#ref!,"gone")',
      B4: '=IFERROR(#N/A,"na")',
      B5: '=SUM(#REF!)',
      B6: '=#null!',
      B7: '=IFERROR(B6,0)',
    });
    expect(['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7'].map(v)).toEqual(['1', '#REF!', 'gone', 'na', '#REF!', '#NULL!', '0']);
  });

  it('counts the cells holding an error given as the criterion, not blank ones', () => {
    const v = calc({ A1: '=1/0', A4: '=1/0', A5: 'x', B1: '1', B2: '2', B4: '4', C1: '=COUNTIF(A1:A5,#DIV/0!)', C2: '=SUMIF(A1:A5,#DIV/0!,B1:B5)', C3: '=COUNTIF(A1:A5,A1)' });
    expect(['C1', 'C2', 'C3'].map(v)).toEqual(['2', '5', '2']);
  });

  it('keeps an apostrophe in a criterion, which only marks text when typed in a cell', () => {
    const v = calc({ A1: 'abc', A2: "''abc", A3: '5', B1: '=COUNTIF(A1,"\'abc")', B2: '=COUNTIF(A2,"\'abc")', B3: '=COUNTIF(A1,"abc")', B4: '=SUMIF(A1:A2,"\'abc",A3:A4)' });
    expect(['A2', 'B1', 'B2', 'B3', 'B4'].map(v)).toEqual(["'abc", '0', '1', '1', '0']);
  });
});
