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

  it('reads each side exactly, without sampling', () => {
    expect(answer('solve x = 3!').card?.headline).toBe('x = 6');
    expect(answer('solve x + 100000000000000000 = 100000000000000000').card?.headline).toBe('x = 0');
    expect(answer('solve sqrt(4)x = 6').card?.headline).toBe('x = 3');
    expect(answer('solve 2pi x = 2pi').card?.headline).toBe('x = 1');
    expect(answer('solve 1000000000001x = 1000000000000x').card?.headline).toBe('x = 0');
    expect(answer('solve 0.1x + 0.2x = 0.3x').card?.headline).toBe('Any x');
    expect(answer('solve 1.0000000000001x = x').card?.headline).toBe('x = 0');
    expect(answer('solve x + 1000000000000001 = 1000000000000000').card?.headline).toBe('x = -1');
    expect(answer('solve x + 9007199254740992 + 1 = 9007199254740992').card?.headline).toBe('x = -1');
    expect(answer('solve x + 100000000000000000001 = 100000000000000000000').card?.headline).toBe('x = -1');
    expect(answer('solve pi x - pi x + x = 2').card?.headline).toBe('x = 2');
    expect(detectEquation('solve (pi - pi)x^2 + x = 2')).toBeNull();
    expect(answer('solve x + (9007199254740992 + 1 - 9007199254740992) = 0').card?.headline).toBe('x = -1');
    expect(answer('solve x + 9007199254740993 = 9007199254740992').card?.headline).toBe('x = -1');
    expect(answer('solve x = 1.0000000000000004 - 1.0000000000000002').card?.headline).toBe('x = 2e-16');
    expect(answer('solve x^(0.5+0.5) = 2').card?.headline).toBe('x = 2');
    expect(answer('solve x = (1.5+1.5)!').card?.headline).toBe('x = 6');
    expect(answer('solve x = round(0.5 - 1e-20)').card?.headline).toBe('x = 0');
    expect(answer('solve x = floor(1 - 1e-20) + ceil(1 + 1e-20)').card?.headline).toBe('x = 2');
    expect(answer('solve x = (-2)^1').card?.headline).toBe('x = -2');
    expect(answer('solve x^2 + 100000000x + 2500000000000001 = 0').card?.headline).toBe('x = -50,000,000 ± 1i');
    expect(answer('solve (1000000x - 2)(1000000x - 2.000002) = 0').card?.headline).not.toMatch(/^x = (\S+) or \1$/);
    expect(answer('solve 0.1 * 3 x = 0.3').card?.headline).toBe('x = 1');
    expect(answer('solve floor(2.5)x = 4').card?.headline).toBe('x = 2');
    expect(answer('solve x = sqrt(16) + 0.1 - 0.1').card?.headline).toBe('x = 4');
    // Written numbers are exact fractions, so a tiny one survives the arithmetic it goes through.
    expect(answer('solve (1e-400x)^0 = x + 1').card?.headline).toBe('x = 0');
    // A base that underflows to a float zero is not finite information: refuse it.
    expect(detectEquation('solve (exp(-1000)x)^0 = x + 1')).toBeNull();
    // Function domains and poles are checked across the argument's error interval.
    expect(detectEquation('solve x = asin(1 + 1e-20)')).toBeNull();
    expect(detectEquation('solve x = acos(-1 - 1e-20)')).toBeNull();
    expect(answer('solve x = asin(1)').card?.headline).toBe('x = 1.570796327');
    expect(detectEquation('solve x = tan(pi/2)')).toBeNull();
    expect(detectEquation('solve x = tan(pi/2) + 1e17')).toBeNull();
    expect(detectEquation('solve x = tan(3pi/2) - 1e17')).toBeNull();
    expect(answer('solve x = tan(pi/4)').card?.headline).toBe('x = 1');
    expect(answer('solve x = tan(0.1)').card?.headline).toBe('x = 0.1003346721');
    // A zero base needs an exponent known to be positive.
    expect(detectEquation('solve x = 0^(1 - cos(1e-10))')).toBeNull();
    expect(answer('solve x = 0^1').card?.headline).toBe('x = 0');
    expect(answer('solve x = 0^0.5').card?.headline).toBe('x = 0');
    // An exact discriminant too small for a float is left to the model, not given a made-up size.
    expect(detectEquation('solve x^2 + 2x + (1 + 1e-400) = 0')).toBeNull();
    expect(answer('solve x^2 + 2x + (1 + 1e-200) = 0').card?.headline).toBe('x = -1 ± 1e-100i');
    // A scaled discriminant near the bottom of the float range (−1e-306) is kept.
    expect(answer('solve 5e149x^2 + 1e150x + (5e149 + 5e-157) = 0').card?.headline).toBe('x = -1 ± 1e-153i');
    expect(answer('solve (1e-400)^0 x = 1').card?.headline).toBe('x = 1');
    expect(answer('solve max(1e-400, 1) x = 1').card?.headline).toBe('x = 1');
    expect(answer('solve 1e-400 * 1e400 x = 2').card?.headline).toBe('x = 2');
    expect(answer('solve 0.1x + 0.7x = 0.8x').card?.headline).toBe('Any x');
    expect(answer('solve 3 * 0.1x = 0.3x').card?.headline).toBe('Any x');
    expect(answer('solve x/3 * 3 = x').card?.headline).toBe('Any x');
    expect(answer('solve 2^10 x = 1024').card?.headline).toBe('x = 1');
    expect(answer('solve round(0.4)x + x = 3').card?.headline).toBe('x = 3');
    expect(answer('solve x^2 + 2x + 1 = 0').card?.headline).toBe('x = -1');
    expect(answer('solve x^2 + 2x + 1.0000000000005 = 0').card?.headline).toMatch(/i$/);
    expect(answer('solve (x - 0.1)(x - 0.1) = 0').card?.headline).toBe('x = 0.1');
    expect(answer('solve x + 1000000000001 = 1000000000000').card?.headline).toBe('x = -1');
    expect(answer('solve x = max(5, 100)').card?.headline).toBe('x = 100');
    expect(answer('solve x = min(5, 100)').card?.headline).toBe('x = 5');
  });

  it('keeps small and large coefficients and roots', () => {
    expect(answer('0.0000001x^2 = 0.0000001').card?.headline).toBe('x = -1 or 1');
    expect(answer('1e200x^2 = 1e200').card?.headline).toBe('x = -1 or 1');
    expect(answer('0.0000000000001x = 0.0000000000002').card?.headline).toBe('x = 2');
    expect(answer('10000000000000x = 1').card?.headline).toBe('x = 1e-13');
  });

  it('refuses what is not a polynomial in one letter', () => {
    expect(detectEquation('solve for y: 2x + y = 5')).toBeNull();
    expect(detectEquation('solve abs(x-10) = 10-x')).toBeNull();
    expect(detectEquation('solve (x+1)(x+2)(x+3)(x+4)(x+5)(x+6)(x+7) = 1')).toBeNull();
    expect(detectEquation('solve sqrt(x) = 3')).toBeNull();
    expect(detectEquation('solve x/(x+1) = 2')).toBeNull();
    expect(detectEquation('solve x = 1e308 + 1e308 - 1e308')).toBeNull();
    expect(detectEquation('solve 1e-200x^2 = 1e200')).toBeNull();
    expect(detectEquation('solve 1e-400x^2 = 1e-200')).toBeNull();
    expect(detectEquation('solve 1e-200 * 1e-200 x = 1')).toBeNull();
    expect(detectEquation('solve sin((1 + 1e-20 - 1)x) = 0')).toBeNull();
    expect(detectEquation('solve sin((pi - pi)x) = 0')).toBeNull();
    expect(detectEquation('solve x = sqrt(2)^2 - 2')).toBeNull();
    expect(detectEquation('solve x = (-2)^(1 + 1e-20)')).toBeNull();
    expect(detectEquation('solve x = round(pi - 3 + 2.5 - 0.14159265358979312)')).toBeNull();
    expect(detectEquation('solve 10^-400 x = 1')).toBeNull();
    expect(detectEquation('solve exp(-1000) x = 1')).toBeNull();
  });

  it('routes', () => {
    expect(route('solve 2x + 3 = 11', DEFAULT_TOOLS)?.tool).toBe('equations');
    expect(route('2+2', DEFAULT_TOOLS)?.tool).toBe('calculator');
  });
});
