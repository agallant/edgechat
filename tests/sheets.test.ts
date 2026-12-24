import { describe, expect, it } from 'vitest';
import { display, evaluateGrid, formatNumber, literal, parseFormula, references } from '../src/sheets/formula';
import { colName, padGrid, parseCsv, parseRef, toCsv, trimGrid, type Grid } from '../src/sheets/grid';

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
    expect(parseCsv('a;b\n1,5;2')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ]);
    expect(parseCsv('a\tb\n1\t2')[1]).toEqual(['1', '2']);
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
