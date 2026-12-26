import { describe, expect, it } from 'vitest';
import { acceptFunction, fillDown, fillRange, suggestFunctions } from '../src/sheets/fill';
import { shiftFormula } from '../src/sheets/grid';
import { evaluateGrid } from '../src/sheets/formula';

describe('moving a formula', () => {
  it('shifts relative references, keeps $ parts and quoted text', () => {
    expect(shiftFormula('=A1+B2*$C$1', 0, 2)).toBe('=A3+B4*$C$1');
    expect(shiftFormula('=SUM(A1:A3)', 1, 1)).toBe('=SUM(B2:B4)');
    expect(shiftFormula('=$A1+A$1', 1, 1)).toBe('=$A2+B$1');
    expect(shiftFormula('=IF(A1>0,"A1 ok","no")', 0, 1)).toBe('=IF(A2>0,"A1 ok","no")');
    expect(shiftFormula('=A1', 0, -1)).toBe('=#REF!');
    expect(shiftFormula('=LOG10(A1)', 0, 1)).toBe('=LOG10(A2)');
    expect(shiftFormula('plain A1', 0, 1)).toBe('plain A1');
  });
});

describe('fill down', () => {
  const g = () => [
    ['Item', 'Qty', 'Price', 'Total'],
    ['Tea', '2', '3.5', '=B2*C2'],
    ['Milk', '1', '1.2', ''],
    ['Bread', '3', '2', ''],
    ['', '', '', ''],
  ];

  it('fills empty cells as far as the data beside them goes', () => {
    expect(fillRange(g(), 3, 1)).toBe(2);
    const { grid, count } = fillDown(g(), 3, 1);
    expect(count).toBe(2);
    expect(grid.map((r) => r[3])).toEqual(['Total', '=B2*C2', '=B3*C3', '=B4*C4', '']);
    expect(evaluateGrid(grid)[3]![3]).toBe(6);
  });

  it('continues a series of numbers and copies text', () => {
    const grid = [
      ['1', 'x'],
      ['2.5', 'x'],
      ['', 'x'],
      ['', 'x'],
    ];
    expect(fillDown(grid, 0, 1).grid.map((r) => r[0])).toEqual(['1', '2.5', '4', '5.5']);
    const text = [['a', 'Mon'], ['', 'x'], ['', 'x']];
    expect(fillDown(text, 1, 0).grid.map((r) => r[1])).toEqual(['Mon', 'x', 'x']);
    expect(fillDown(text, 0, 0).grid.map((r) => r[0])).toEqual(['a', 'a', 'a']);
  });

  it('continues percentages, exponents and long decimals from the numbers they stand for', () => {
    const col = (a: string, b: string) => [[a, 'x'], [b, 'x'], ['', 'x'], ['', 'x']];
    expect(fillDown(col('10%', '20%'), 0, 1).grid.map((r) => r[0])).toEqual(['10%', '20%', '30%', '40%']);
    expect(fillDown(col('1e-3', '2e-3'), 0, 1).grid.map((r) => r[0])).toEqual(['1e-3', '2e-3', '0.003', '0.004']);
    expect(fillDown(col('0.1', '0.2'), 0, 1).grid.map((r) => r[0])).toEqual(['0.1', '0.2', '0.3', '0.4']);
    // More decimal places than toFixed takes (100) doesn't throw.
    const long = `0.2${'0'.repeat(100)}`;
    expect(fillDown(col('0.1', long), 0, 1).grid.map((r) => r[0])).toEqual(['0.1', long, '0.3', '0.4']);
    // Whole numbers keep every digit, past the 15 a fraction is rounded to.
    expect(fillDown(col('999999999999999', '1000000000000000'), 0, 1).grid.map((r) => r[0])).toEqual([
      '999999999999999',
      '1000000000000000',
      '1000000000000001',
      '1000000000000002',
    ]);
  });

  it('fills one cell with nothing beside it, and nothing over data', () => {
    const lone = [['5'], [''], ['']];
    expect(fillDown(lone, 0, 0).grid.map((r) => r[0])).toEqual(['5', '5', '']);
    const blocked = [['5', 'a'], ['7', 'b']];
    expect(fillDown(blocked, 0, 0).count).toBe(0);
  });
});

describe('function suggestions', () => {
  it('offers functions for the word being typed in a formula', () => {
    expect(suggestFunctions('=SU')).toEqual(expect.arrayContaining(['SUM', 'SUMIF']));
    expect(suggestFunctions('=A1+av')).toContain('AVERAGE');
    expect(suggestFunctions('=IF(co')).toEqual(expect.arrayContaining(['COUNT', 'COUNTIF']));
    expect(suggestFunctions('SU')).toEqual([]);
    expect(suggestFunctions('="SU')).toEqual([]);
    expect(suggestFunctions('=A1')).toEqual([]);
    expect(acceptFunction('=A1+av', 'AVERAGE')).toBe('=A1+AVERAGE(');
    expect(suggestFunctions('=1.5SU')).toEqual([]);
  });

  it('offers the functions worked out outside the table too', () => {
    expect(suggestFunctions('=IFE')).toContain('IFERROR');
    expect(suggestFunctions('=vl')).toContain('VLOOKUP');
  });

  it('finds the last word without going back over a long formula', () => {
    const text = `="${'A'.repeat(50_000)}"&SU`;
    const t0 = performance.now();
    expect(suggestFunctions(text)).toContain('SUM');
    expect(acceptFunction(text, 'SUM').endsWith('"&SUM(')).toBe(true);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
