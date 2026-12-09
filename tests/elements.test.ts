import { describe, expect, it } from 'vitest';
import { answerElement, detectElement, ELEMENTS, findElement, molarMass, parseFormula } from '../src/onebox/elements';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

const answer = (q: string) => {
  const i = detectElement(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerElement(i);
};
const mass = (f: string) => {
  const c = parseFormula(f);
  if (!c) throw new Error(`not a formula: ${f}`);
  return molarMass(c);
};

describe('the table', () => {
  it('has all 118 elements in order', () => {
    expect(ELEMENTS).toHaveLength(118);
    expect(ELEMENTS[0]).toMatchObject({ number: 1, symbol: 'H', mass: 1.008 });
    expect(ELEMENTS[78]).toMatchObject({ number: 79, symbol: 'Au', name: 'Gold' });
    expect(ELEMENTS[117]).toMatchObject({ number: 118, symbol: 'Og', unstable: true });
    expect(new Set(ELEMENTS.map((e) => e.symbol)).size).toBe(118);
    expect(ELEMENTS.every((e) => e.mass > 0 && e.category)).toBe(true);
    // Masses rise with atomic number, apart from the few known inversions.
    const inversions = ELEMENTS.filter((e, i) => i > 0 && e.mass < (ELEMENTS[i - 1]?.mass ?? 0)).map((e) => e.symbol);
    expect(inversions).toEqual(['K', 'Ni', 'I', 'Pa', 'Np', 'Am', 'Hs']);
  });

  it('finds by name or symbol', () => {
    expect(findElement('iron')?.symbol).toBe('Fe');
    expect(findElement('NA')?.name).toBe('Sodium');
    expect(findElement('aluminum')?.number).toBe(13);
    expect(findElement('xx')).toBeNull();
  });
});

describe('formulas', () => {
  it.each([
    ['H2O', 18.015],
    ['H2SO4', 98.072],
    ['Ca(OH)2', 74.092],
    ['CuSO4·5H2O', 249.68],
    ['[Fe(CN)6]3-', 211.95],
    ['SO4^2-', 96.06],
    ['C6H12O6', 180.156],
    ['NaCl', 58.44],
  ])('%s', (f, want) => {
    expect(mass(f)).toBeCloseTo(want, 1);
  });

  it('rejects what isn’t a formula', () => {
    expect(parseFormula('h2o')).toBeNull();
    expect(parseFormula('Xy2')).toBeNull();
    expect(parseFormula('Ca(OH2')).toBeNull();
    expect(parseFormula('Ca(]')).toBeNull();
    expect(parseFormula('hello')).toBeNull();
  });
});

describe('answers', () => {
  it('describes elements', () => {
    expect(answer('what is element 79').card?.headline).toBe('Gold (Au)');
    expect(answer('atomic mass of iron').card?.rows?.[1]).toEqual({ label: 'Atomic mass', value: '55.845' });
    expect(answer('what element is Na?').card?.headline).toBe('Sodium (Na)');
    expect(answer('technetium atomic mass').card?.rows?.[1]?.value).toBe('[97]');
    expect(detectElement('element 119')).toBeNull();
    expect(detectElement('what is the fifth element')).toBeNull();
  });

  it('gives molar masses with the share of each element', () => {
    const a = answer('molar mass of H2SO4');
    expect(a.card?.headline).toBe('98.072 g/mol');
    expect(a.card?.rows?.map((r) => r.label)).toEqual(['H × 2', 'S', 'O × 4']);
    expect(answer('C6H12O6 molar mass').card?.headline).toBe('180.16 g/mol');
    expect(detectElement('molar mass of water')).toBeNull();
  });

  it('routes', () => {
    expect(route('molar mass of NaCl', DEFAULT_TOOLS)?.tool).toBe('elements');
    expect(route('who discovered gold', DEFAULT_TOOLS)?.tool).toBe('wikipedia');
  });
});
