import { describe, expect, it } from 'vitest';
import { affected, buildGraph, readersOf, type CellNames } from '../src/notebook/graph';

const cell = (id: string, defs: string[], refs: string[] = []): CellNames => ({ id, defs, refs });

describe('notebook graph', () => {
  it('orders cells by what they read, not where they are', () => {
    const g = buildGraph([cell('c', ['z'], ['y']), cell('a', ['x']), cell('b', ['y'], ['x'])]);
    expect(g.order).toEqual(['a', 'b', 'c']);
    expect(g.errors.size).toBe(0);
    expect(affected(g, ['a'])).toEqual(['a', 'b', 'c']);
    expect(affected(g, ['b'])).toEqual(['b', 'c']);
  });

  it('keeps notebook order between independent cells', () => {
    expect(buildGraph([cell('a', ['x']), cell('b', ['y']), cell('c', [], ['x', 'y'])]).order).toEqual(['a', 'b', 'c']);
  });

  it('turns down a name defined twice, and what reads it', () => {
    const g = buildGraph([cell('a', ['x']), cell('b', ['x']), cell('c', [], ['x']), cell('d', ['w'])]);
    expect(g.errors.get('a')).toMatch(/`x` is defined in another cell/);
    expect(g.errors.get('b')).toMatch(/`x`/);
    expect(g.order).toEqual(['d']);
  });

  it('finds cycles, and the cells downstream of one', () => {
    const g = buildGraph([cell('a', ['x'], ['y']), cell('b', ['y'], ['x']), cell('c', [], ['y']), cell('d', ['q'])]);
    expect(g.errors.get('a')).toMatch(/cycle/);
    expect(g.errors.get('b')).toMatch(/cycle/);
    expect(g.errors.get('c')).toMatch(/reads names from a cell in a cycle/);
    expect(g.order).toEqual(['d']);
  });

  it('never links cells through private names', () => {
    const g = buildGraph([cell('a', ['_tmp']), cell('b', ['_tmp'], ['_tmp'])]);
    expect(g.errors.size).toBe(0);
    expect(g.parents.get('b')?.size).toBe(0);
  });
});

describe('notebook graph: the cells a removed name leaves out of date', () => {
  it('follows readers and their readers, but not through private names', () => {
    const cells = [cell('a', ['x']), cell('b', ['y'], ['x']), cell('c', [], ['y']), cell('d', ['q']), cell('e', ['_tmp'], ['x']), cell('f', ['_tmp'], ['_tmp'])];
    expect([...readersOf(cells, ['x'])].sort()).toEqual(['b', 'c', 'e']);
    expect([...readersOf(cells, ['x'], 'b')].sort()).toEqual(['e']);
    expect(readersOf(cells, ['_tmp']).size).toBe(0);
  });
});
