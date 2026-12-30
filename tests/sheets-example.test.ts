import { describe, expect, it } from 'vitest';
import { apply, fillByExample, learn } from '../src/sheets/example';

const fill = (rows: string[][], c: number) => fillByExample(rows, c);

describe('fill by example', () => {
  it('learns a piece of another cell from one example', () => {
    const rows = [
      ['Ada Lovelace', 'Ada'],
      ['Alan Turing', ''],
      ['Grace Brewster Hopper', ''],
    ];
    expect(fill(rows, 1)).toMatchObject({ count: 2, grid: [rows[0], ['Alan Turing', 'Alan'], ['Grace Brewster Hopper', 'Grace']] });
  });

  it('takes the last word from the end, so middle names are skipped', () => {
    const { grid } = fill([['Ada Lovelace', 'Lovelace'], ['Grace Brewster Hopper', '']], 1);
    expect(grid[1]![1]).toBe('Hopper');
  });

  it('mixes pieces, fixed text and case', () => {
    const rows = [
      ['ada', 'lovelace', 'Lovelace, A.'],
      ['alan', 'turing', ''],
    ];
    expect(fill(rows, 2).grid[1]![2]).toBe('Turing, A.');
    const emails = [
      ['Ada Lovelace', 'ada.lovelace@example.org'],
      ['Alan Turing', ''],
    ];
    expect(fill(emails, 1).grid[1]![1]).toBe('alan.turing@example.org');
  });

  it('uses more examples to settle what one leaves open', () => {
    // From one example "1" could be the first word or the first letter of "10"…
    const parts = learn(
      [
        { row: ['2024-01-15'], out: '15/01' },
        { row: ['2023-12-09'], out: '09/12' },
      ],
      1,
    );
    expect(parts && apply(parts, ['1999-07-04'])).toBe('04/07');
  });

  it('leaves out a heading that fits no rule', () => {
    const rows = [
      ['Name', 'First'],
      ['Ada Lovelace', 'Ada'],
      ['Alan Turing', ''],
    ];
    expect(fill(rows, 1)).toMatchObject({ count: 1, examples: 1 });
    expect(fill(rows, 1).grid[1]![1]).toBe('Ada');
    expect(fill(rows, 1).grid[2]![1]).toBe('Alan');
  });

  it('skips a row without the piece, and fills nothing from text alone', () => {
    const rows = [
      ['Ada Lovelace', 'Lovelace'],
      ['Plato', ''],
      ['Alan Turing', ''],
    ];
    // "Plato" has a last word too: it's its only one.
    expect(fill(rows, 1).grid.map((r) => r[1])).toEqual(['Lovelace', 'Plato', 'Turing']);
    const second = [
      ['Ada King Lovelace', 'King'],
      ['Plato', ''],
    ];
    expect(fill(second, 1).count).toBe(0);
    expect(fill([['x', 'fixed'], ['y', '']], 1).count).toBe(0);
  });

  it('does nothing with no example, nothing to fill, or examples that disagree', () => {
    expect(fill([['a', ''], ['b', '']], 1).count).toBe(0);
    expect(fill([['a', 'a']], 1).count).toBe(0);
    expect(
      fill(
        [
          ['Ada Lovelace', 'Ada'],
          ['Alan Turing', 'Turing'],
          ['Grace Hopper', ''],
        ],
        1,
      ).count,
    ).toBe(0);
  });

  it('joins initials, and keeps fixed text whole', () => {
    expect(fill([['Ada Lovelace', 'AL'], ['Grace Hopper', '']], 1).grid[1]![1]).toBe('GH');
    expect(fill([['Ada', 'Ada@lovelace.example'], ['Alan', '']], 1).grid[1]![1]).toBe('Alan@lovelace.example');
  });

  it('stays quick on long cells', () => {
    const long = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
    const out = Array.from({ length: 40 }, (_, i) => `w${59 - i}`).join('-');
    const t = performance.now();
    fill([[long, long, out], [long, long, '']], 2);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it('reads words in any script and keeps formulas out', () => {
    expect(fill([['Zoë Ångström', 'Å.'], ['Émile Zola', '']], 1).grid[1]![1]).toBe('Z.');
    expect(fill([['=A2', 'x'], ['=A3', '']], 1).count).toBe(0);
  });
});
