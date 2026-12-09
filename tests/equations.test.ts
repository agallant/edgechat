import { describe, expect, it } from 'vitest';
import { answerEquation, detectEquation, solve } from '../src/onebox/equations';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';

const answer = (q: string) => {
  const i = detectEquation(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerEquation(i);
};

describe('solving', () => {
  it('solves', () => {
    expect(solve(0, 2, -8)).toEqual({ kind: 'real', roots: [4] });
    expect(solve(1, -5, 6)).toEqual({ kind: 'real', roots: [2, 3] });
    expect(solve(1, -2, 1)).toEqual({ kind: 'real', roots: [1] });
    expect(solve(1, 0, 1)).toEqual({ kind: 'complex', re: 0, im: 1 });
    expect(solve(0, 0, 0)).toEqual({ kind: 'all' });
    expect(solve(0, 0, 3)).toEqual({ kind: 'none' });
    // No cancellation: the small root of x² + 1e8·x + 1 is about -1e-8, not 0.
    const r = solve(1, 1e8, 1);
    expect(r.kind === 'real' && r.roots[1]).toBeCloseTo(-1e-8, 15);
  });
});

describe('equations', () => {
  it.each([
    ['solve 2x + 3 = 11', 'x = 4'],
    ['x^2 - 5x + 6 = 0', 'x = 2 or 3'],
    ['3(y - 2) = 2y + 1', 'y = 7'],
    ['what is x if 5x = 2', 'x = 0.4'],
    ['solve x^2 = 2', 'x = -1.414213562 or 1.414213562'],
    ['x^2 + 2x + 5 = 0', 'x = -1 ± 2i'],
    ['solve for n: n/4 + 1 = 3', 'n = 8'],
    ['2x = 2x + 1, solve for x', 'No solution'],
    ['solve x + 1 = 1 + x', 'Any x'],
  ])('%s', (q, headline) => {
    expect(answer(q).card?.headline).toBe(headline);
  });

  it('shows the standard form for quadratics', () => {
    expect(answer('x(x + 1) = 6').card?.rows).toEqual([{ label: 'Standard form', value: 'x² + x − 6 = 0' }]);
  });

  it('typesets the form without zero terms or ones', () => {
    expect(answer('solve -x^2 + 4 = 0').card?.rows?.[0]?.value).toBe('−x² + 4 = 0');
    expect(answer('2x^2 = 3x').card?.rows?.[0]?.value).toBe('2x² − 3x = 0');
  });

  it('leaves the rest alone', () => {
    expect(detectEquation('x^3 = 8')).toBeNull();
    expect(detectEquation('1/x = 2')).toBeNull();
    expect(detectEquation('E = mc^2')).toBeNull();
    expect(detectEquation('2 + 2 = 4')).toBeNull();
    expect(detectEquation('love = x')).toBeNull();
    expect(detectEquation('sin(x) = 0')).toBeNull();
  });

  it('routes', () => {
    expect(route('solve 2x + 3 = 11', DEFAULT_TOOLS)?.tool).toBe('equations');
    expect(route('2+2', DEFAULT_TOOLS)?.tool).toBe('calculator');
  });
});
