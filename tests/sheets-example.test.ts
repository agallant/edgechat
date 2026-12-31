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

  it('keeps marks with their letters, and takes a whole first letter', () => {
    expect(fill([['राम कुमार', 'राम'], ['सीता शर्मा', '']], 1).grid[1]![1]).toBe('सीता');
    expect(fill([['Jose\u0301 Diaz', 'Jose\u0301'], ['Anne Roy', '']], 1).grid[1]![1]).toBe('Anne');
    expect(fill([['Ada', 'A.'], ['\u{10400}da', '']], 1).grid[1]![1]).toBe('\u{10400}.');
    expect(fill([['Ada', 'A.'], ['e\u0301mile', '']], 1).grid[1]![1]).toBe('e\u0301.');
    expect(fill([['Ada', '\u{10400}', 'Ada \u{10400}'], ['Grace', '\u{10401}', '']], 2).grid[1]![2]).toBe('Grace \u{10401}');
  });

  it('reads a text-marked cell without its apostrophe, and keeps the mark on results', () => {
    expect(fill([["'Ada Lovelace", 'Ada Lovelace'], ["'Grace Brewster Hopper", '']], 1).grid[1]![1]).toBe('Grace Brewster Hopper');
    expect(fill([['Ada Lovelace', "'Ada"], ['Grace Hopper', '']], 1).grid[1]![1]).toBe("'Grace");
    expect(fill([["'=x y", 'x'], ["'=a b", '']], 1).grid[1]![1]).toBe('a');
    expect(fill([["'=x y", "'=x"], ["'=a b", '']], 1).grid[1]![1]).toBe("'=a");
    // A result that would read as a formula, or lose its own apostrophe, is marked as text.
    expect(fill([['Ada', 'Ada'], ["'=x", '']], 1).grid[1]![1]).toBe("'=x");
    expect(fill([['Ada', 'Ada'], ["''x", '']], 1).grid[1]![1]).toBe("''x");
    // A code with leading zeros (or too many digits for a number) keeps its digits; plain numbers stay numbers.
    expect(fill([['Code A', 'A'], ['Code 00123', '']], 1).grid[1]![1]).toBe("'00123");
    expect(fill([['Code A', 'A'], ['Code 12345678901234567890', '']], 1).grid[1]![1]).toBe("'12345678901234567890");
    expect(fill([['Code A', 'A'], ['Code 123', '']], 1).grid[1]![1]).toBe('123');
    expect(fill([['Code A', 'A'], ['Code 12E5', '']], 1).grid[1]![1]).toBe("'12E5");
    expect(fill([['A', 'A'], ['00123.50', '']], 1).grid[1]![1]).toBe("'00123.50");
    expect(fill([['A', 'A'], ['1.50', '']], 1).grid[1]![1]).toBe('1.50');
    expect(fill([['A', 'A'], ['1.500000000000000', '']], 1).grid[1]![1]).toBe('1.500000000000000');
    expect(fill([['A', 'A'], ['0.000000000000001', '']], 1).grid[1]![1]).toBe('0.000000000000001');
    // A whole code longer than a number holds, even one ending in zeros, and a value the number
    // doesn't give back (too many digits, or so small it becomes 0) stay text.
    expect(fill([['A', 'A'], ["'10000000000000000000000000", '']], 1).grid[1]![1]).toBe("'10000000000000000000000000");
    expect(fill([['A', 'A'], ["'1.23456789012345678", '']], 1).grid[1]![1]).toBe("'1.23456789012345678");
    expect(fill([['A', 'A'], ["'1000000000000000100.0", '']], 1).grid[1]![1]).toBe("'1000000000000000100.0");
    const tiny = `0.${'0'.repeat(323)}1`;
    expect(fill([['A', 'A'], [`'${tiny}`, '']], 1).grid[1]![1]).toBe(`'${tiny}`);
  });

  it('never copies a formula from a row it fills', () => {
    const out = fill([['Ada Lovelace', '1', 'Ada Lovelace'], ['=B2&C2', '2', '']], 2);
    expect(out.count).toBe(0);
    expect(out.grid[1]![2]).toBe('');
  });

  it('leaves out a heading that shares a word with its source heading', () => {
    const first = fill([['Name', 'First name'], ['Ada Lovelace', 'Ada'], ['Grace Hopper', 'Grace'], ['Alan Turing', '']], 1);
    expect(first.grid[3]![1]).toBe('Alan');
    const last = fill([['Full name', 'Last name'], ['Ada Lovelace', 'Lovelace'], ['Grace Hopper', 'Hopper'], ['Alan Turing', '']], 1);
    expect(last.grid[3]![1]).toBe('Turing');
  });

  it('splits each cell once, so a cell of many words stays quick', () => {
    const long = Array.from({ length: 1600 }, (_, i) => `w${i}`).join(' ');
    const t = performance.now();
    fill([[long, 'w0'], [long, '']], 1);
    expect(performance.now() - t).toBeLessThan(400);
  });
});
