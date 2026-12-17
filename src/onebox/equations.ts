/**
 * Linear and quadratic equations in one variable, solved on the device: "solve 2x + 3 = 11",
 * "x^2 - 5x + 6 = 0", "3(y - 2) = 2y + 1". Each side is read as a polynomial in the variable,
 * term by term, so the coefficients are exact; anything that isn't a polynomial of degree two or
 * less (a second letter, x inside abs or sqrt, dividing by x) is left to the model.
 */
import { evaluate, formatNumber } from './calc';
import type { ToolAnswer } from './types';

export interface EquationIntent {
  kind: 'equation';
  /** As typed, without the "solve" or "for x". */
  equation: string;
  variable: string;
  a: number;
  b: number;
  c: number;
}

const VARS = ['x', 'y', 'n', 't', 'a', 'b', 'z'];

export function detectEquation(message: string): EquationIntent | null {
  const s = message
    .trim()
    // Only "?" and "." are punctuation here: "x = 3!" is a factorial.
    .replace(/[?.]+$/, '')
    .replace(/^(?:(?:please|can you|could you)\s+)+/i, '');
  if (s.length > 150) return null;
  const m = /^(?:solve(?: for ([a-z]))?:?\s+|(?:find|what is|what's|whats) ([a-z])(?: if| when| given)?:?\s+)?([^=]+=[^=]+?)(?:,?\s+(?:solve )?for ([a-z]))?$/i.exec(s);
  if (!m) return null;
  const equation = (m[3] ?? '').trim();
  const named = (m[1] ?? m[2] ?? m[4] ?? '').toLowerCase();
  const variable = named || VARS.find((v) => standalone(v).test(equation.toLowerCase())) || '';
  if (!variable || !standalone(variable).test(equation.toLowerCase())) return null;
  // Without "solve" or "find x", insist that it looks like algebra: a digit next to the variable or
  // a power, so a sentence with an "=" in it isn't read as an equation.
  if (!m[1] && !m[2] && !m[4] && !/solve/i.test(s) && !new RegExp(`\\d\\s*${variable}|${variable}\\s*\\^|\\(`, 'i').test(equation)) return null;
  const [lhs = '', rhs = ''] = equation.split('=');
  const l = polynomialOf(lhs, variable);
  const r = polynomialOf(rhs, variable);
  if (!l || !r) return null;
  const [c = 0, b = 0, a = 0] = add(l, negated(r)).map(([v]) => v);
  if (![a, b, c].every(Number.isFinite)) return null;
  // Coefficients so far apart that scaling them would underflow one to zero (1e-200x² = 1e200)
  // are left to the model rather than answered wrongly.
  const largest = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  if ([a, b, c].some((v) => v !== 0 && Math.abs(v) / largest < 1e-150)) return null;
  if (a === 0 && b === 0) {
    // "2 = 2" or "x = x" isn't worth answering unless asked to solve it.
    if (!m[1] && !m[2] && !m[4] && !/solve/i.test(s)) return null;
  }
  return { kind: 'equation', equation, variable, a, b, c };
}

function standalone(v: string, flags = ''): RegExp {
  return new RegExp(`(?<![a-z])${v}(?![a-z])`, flags);
}

// ---- Reading a side as a polynomial ----

/**
 * A coefficient and a bound on its rounding error: the true value is within v ± e. Integers are
 * exact until they pass 2^53; anything else picks up half an ulp per operation.
 */
type Coef = [v: number, e: number];
/** Coefficients, lowest power first: [c, b, a] is a·x² + b·x + c. Degree two at most. */
type Poly = Coef[];

const U = Number.EPSILON / 2;
const SAFE = 2 ** 53;

/** The rounded result of an operation whose exact inputs carry error `e` between them. */
function rounded(v: number, e: number): Coef {
  return e === 0 && Number.isInteger(v) && Math.abs(v) <= SAFE ? [v, 0] : [v, e + Math.abs(v) * U];
}

const exact = (v: number): Coef => rounded(v, 0);

const MIN_NORMAL = 2.2250738585072014e-308;

/**
 * NaN, which is refused at the end, for a result that underflowed: a subnormal value, or zero from
 * inputs that weren't (1e-200 · 1e-200). Otherwise the value itself.
 */
function underflowed(v: number, ...inputs: number[]): number {
  if (v === 0) return inputs.length > 0 && inputs.every((x) => x !== 0) ? NaN : 0;
  return Math.abs(v) < MIN_NORMAL ? NaN : v;
}

const CONSTANTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };
const FUNCTIONS = new Set(['sqrt', 'cbrt', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'ln', 'log', 'log10', 'log2', 'exp', 'round', 'floor', 'ceil', 'min', 'max']);

function plus([x, ex]: Coef, [y, ey]: Coef): Coef {
  const [v, e] = rounded(x + y, ex + ey);
  // A sum within its own rounding error of zero is zero: 0.1x + 0.2x - 0.3x cancels, but exact
  // integers never do (1000000000000001 - 1000000000000000 is 1). An overflow stays infinite and
  // is refused later.
  return Number.isFinite(v) && v !== 0 && Math.abs(v) <= e ? [0, e] : [v, e];
}

function product([x, ex]: Coef, [y, ey]: Coef): Coef {
  return rounded(underflowed(x * y, x, y), Math.abs(x) * ey + Math.abs(y) * ex + ex * ey);
}

function add(p: Poly, q: Poly): Poly {
  const out: Poly = [];
  for (let i = 0; i < Math.max(p.length, q.length); i++) out.push(plus(p[i] ?? [0, 0], q[i] ?? [0, 0]));
  return trim(out);
}

function negated(p: Poly): Poly {
  return p.map(([v, e]) => [-v, e]);
}

/** p divided by a constant, or null if the constant could be zero. */
function divided(p: Poly, [k, ek]: Coef): Poly | null {
  if (Math.abs(k) <= ek || k === 0) return null;
  return trim(p.map(([v, e]) => rounded(underflowed(v / k, v), (e + Math.abs(v / k) * ek) / Math.abs(k))));
}

function times(p: Poly, q: Poly): Poly | null {
  const out: Poly = [];
  for (const [i, x] of p.entries()) for (const [j, y] of q.entries()) out[i + j] = plus(out[i + j] ?? [0, 0], product(x, y));
  const r = trim(out.map((c) => c ?? [0, 0]));
  return r.length > 3 ? null : r;
}

function trim(p: Poly): Poly {
  const out = [...p];
  while (out.length > 1 && out[out.length - 1]?.[0] === 0) out.pop();
  return out;
}

const finite = ([v, e]: Coef): boolean => Number.isFinite(v) && Number.isFinite(e);

const constant = (p: Poly): Coef | null => (p.length === 1 ? (p[0] ?? [0, 0]) : null);

type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'id'; v: string } | { t: 'lp' } | { t: 'rp' } | { t: 'comma' };

function tokens(src: string): Tok[] | null {
  const s = src
    .toLowerCase()
    .replace(/−/g, '-')
    .replace(/[×·∙]/g, '*')
    .replace(/÷/g, '/')
    .replace(/\*\*/g, '^')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3');
  const out: Tok[] = [];
  for (let i = 0; i < s.length; ) {
    const c = s[i] ?? '';
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?/.exec(s.slice(i));
    if (num) {
      // "1e-400" is too small for a float: refused rather than read as zero.
      const v = Number(num[0]);
      out.push({ t: 'num', v: underflowed(v, /[1-9]/.test(num[1] ?? '') ? 1 : 0) });
      i += num[0].length;
      continue;
    }
    if ('+-*/^!'.includes(c)) out.push({ t: 'op', v: c });
    else if (c === '(' || c === '[') out.push({ t: 'lp' });
    else if (c === ')' || c === ']') out.push({ t: 'rp' });
    else if (c === ',') out.push({ t: 'comma' });
    else {
      const id = /^[a-zπ][a-z0-9]*/.exec(s.slice(i));
      if (!id) return null;
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    i++;
  }
  return out;
}

/** One side of an equation as a polynomial in the variable, or null if it isn't one. */
export function polynomialOf(side: string, variable: string): Poly | null {
  const toks = tokens(side);
  if (!toks?.length) return null;
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v: string) => {
    const t = peek();
    return t?.t === 'op' && t.v === v;
  };
  const expr = (): Poly | null => {
    let p = term();
    while (p && (isOp('+') || isOp('-'))) {
      const minus = isOp('-');
      i++;
      const q = term();
      p = q ? add(p, minus ? negated(q) : q) : null;
    }
    return p;
  };
  const term = (): Poly | null => {
    let p = unary();
    for (;;) {
      if (!p) return null;
      const t = peek();
      if (t?.t === 'op' && (t.v === '*' || t.v === '/')) {
        i++;
        const q = unary();
        if (!q) return null;
        if (t.v === '*') p = times(p, q);
        else {
          // Only division by a number: "1/x" isn't a polynomial.
          const k = constant(q);
          p = k ? divided(p, k) : null;
        }
      } else if (t?.t === 'id' || t?.t === 'lp') {
        // Implicit multiplication: "2x", "3(y - 2)", "x(x + 1)".
        const q = unary();
        p = q ? times(p, q) : null;
      } else return p;
    }
  };
  const unary = (): Poly | null => {
    if (isOp('-') || isOp('+')) {
      const minus = isOp('-');
      i++;
      const p = unary();
      return p && minus ? negated(p) : p;
    }
    return power();
  };
  const power = (): Poly | null => {
    const base = postfix();
    if (!base || !isOp('^')) return base;
    // A refused value (an underflow) must not vanish into x^0 = 1.
    if (!base.every(finite)) return null;
    i++;
    const exponent = unary();
    const pe = exponent && constant(exponent);
    if (!pe || !Number.isFinite(pe[0])) return null;
    const [e, ee] = pe;
    const k = constant(base);
    if (k) {
      const v = underflowed(Math.pow(k[0], e), k[0]);
      // Error carried through from the base and the exponent, plus the rounding of pow itself.
      const carried = Math.abs(v) * (Math.abs(e) * (k[1] / Math.abs(k[0] || 1)) + Math.abs(Math.log(Math.abs(k[0]) || 1)) * ee);
      return [k[1] === 0 && ee === 0 && Number.isInteger(e) && e >= 0 ? rounded(v, 0) : rounded(v, carried + Math.abs(v) * 2 * U)];
    }
    // A power of the variable needs a whole exponent, and the result must stay at degree two.
    if (ee !== 0 || !Number.isInteger(e) || e < 0 || e > 2) return null;
    let p: Poly | null = [[1, 0]];
    for (let n = 0; n < e && p; n++) p = times(p, base);
    return p;
  };
  const postfix = (): Poly | null => {
    let p = primary();
    while (p && isOp('!')) {
      i++;
      const c = constant(p);
      if (!c || c[1] !== 0) return null;
      const k = c[0];
      if (!Number.isInteger(k) || k < 0 || k > 170) return null;
      let f = 1;
      for (let n = 2; n <= k; n++) f *= n;
      p = [rounded(f, k > 18 ? f * k * U : 0)];
    }
    return p;
  };
  const primary = (): Poly | null => {
    const t = peek();
    if (!t) return null;
    i++;
    if (t.t === 'num') return [exact(t.v)];
    if (t.t === 'lp') {
      const p = expr();
      if (peek()?.t !== 'rp') return null;
      i++;
      return p;
    }
    if (t.t !== 'id') return null;
    if (t.v === variable) return [
      [0, 0],
      [1, 0],
    ];
    if (t.v in CONSTANTS) {
      const v = CONSTANTS[t.v] ?? NaN;
      return [[v, Math.abs(v) * U]];
    }
    if (!FUNCTIONS.has(t.v) || peek()?.t !== 'lp') return null; // another letter: not one variable
    i++;
    // A function of a number is a number ("sqrt(2)x"); a function of the variable isn't a polynomial.
    const args: Coef[] = [];
    for (;;) {
      const a = expr();
      const k = a && constant(a);
      if (!k || !finite(k)) return null;
      args.push(k);
      const n = peek();
      i++;
      if (n?.t === 'rp') break;
      if (n?.t !== 'comma') return null;
    }
    // ", " and not ",": the calculator reads "5,100" as five thousand one hundred.
    const raw = evaluate(`${t.v}(${args.map(([a]) => String(a)).join(', ')})`);
    if (raw === null) return null;
    // Only exp can underflow to an exact zero; round(0.4) = 0 is a real zero.
    const v = t.v === 'exp' ? underflowed(raw, 1) : underflowed(raw);
    // Exact integers in, an exact integer out (sqrt(4), max(5, 100)); otherwise a few ulps, plus
    // whatever error the arguments carried.
    const carried = args.reduce((sum, [a, e]) => sum + e * (1 + Math.abs(v) / Math.abs(a || 1)), 0);
    return [carried === 0 && Number.isInteger(v) ? rounded(v, 0) : rounded(v, carried + Math.abs(v) * 4 * U)];
  };
  const p = expr();
  return p && i === toks.length && p.every(finite) ? p : null;
}

/** Drop float noise from a result for display, without turning a small value into zero. */
function tidy(v: number): number {
  return v === 0 ? 0 : Number(v.toPrecision(12));
}

export type Solution =
  | { kind: 'all' }
  | { kind: 'none' }
  | { kind: 'real'; roots: number[] }
  | { kind: 'complex'; re: number; im: number };

export function solve(a0: number, b0: number, c0: number): Solution {
  // Scale so the largest coefficient is 1: multiplying an equation through by a constant
  // (0.0000001x² = 0.0000001, 1e200x² = 1e200) must not change its roots, and nothing overflows.
  const m = Math.max(Math.abs(a0), Math.abs(b0), Math.abs(c0));
  if (m === 0) return { kind: 'all' };
  const [a, b, c] = [a0 / m, b0 / m, c0 / m];
  if (a === 0) {
    if (b === 0) return { kind: 'none' };
    return { kind: 'real', roots: [tidy(-c / b)] };
  }
  const d = b * b - 4 * a * c;
  // A repeated root only when the discriminant is within its own rounding error of zero (a few
  // ulps of b² and 4ac, after scaling), so x² + 2x + 1.0000000000005 = 0 is complex, not -1.
  if (Math.abs(d) <= 8 * Number.EPSILON * (b * b + Math.abs(4 * a * c))) return { kind: 'real', roots: [tidy(-b / (2 * a))] };
  if (d < 0) return { kind: 'complex', re: tidy(-b / (2 * a)), im: tidy(Math.sqrt(-d) / Math.abs(2 * a)) };
  // The form that avoids cancellation between -b and the square root.
  const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(d));
  const roots = [q / a, c / q].map(tidy).sort((x, y) => x - y);
  return { kind: 'real', roots };
}

const fmt = (v: number) => formatNumber(v, 10);

export function answerEquation(intent: EquationIntent): ToolAnswer {
  const { variable: x, a, b, c } = intent;
  const sol = solve(a, b, c);
  const label = a !== 0 ? 'Quadratic equation' : 'Linear equation';
  let headline: string;
  let sub: string | undefined;
  switch (sol.kind) {
    case 'all':
      headline = `Any ${x}`;
      sub = 'both sides are always equal';
      break;
    case 'none':
      headline = 'No solution';
      sub = 'the two sides can never be equal';
      break;
    case 'real':
      headline = sol.roots.length === 1 ? `${x} = ${fmt(sol.roots[0] ?? 0)}` : `${x} = ${sol.roots.map(fmt).join(' or ')}`;
      if (a !== 0 && sol.roots.length === 1) sub = 'a repeated root';
      break;
    case 'complex':
      headline = `${x} = ${fmt(sol.re)} ± ${fmt(sol.im)}i`;
      sub = 'no real solutions; complex roots';
      break;
  }
  const form = a !== 0 ? `${polynomial([[a, `${x}²`], [b, x], [c, '']])} = 0` : undefined;
  return {
    tool: 'equations',
    markdown: `${intent.equation}: **${headline}**${sub ? ` (${sub})` : ''}`,
    card: { label, lead: intent.equation, headline, sub, ...(form && { rows: [{ label: 'Standard form', value: form }] }) },
  };
}

/** "x² − 5x + 6": no zero terms, no 1 before a variable, minus signs as typeset. */
function polynomial(terms: [number, string][]): string {
  let out = '';
  for (const [k, v] of terms) {
    if (k === 0) continue;
    const abs = Math.abs(k);
    const body = `${abs === 1 && v ? '' : fmt(abs)}${v}`;
    out += out ? ` ${k < 0 ? '−' : '+'} ${body}` : `${k < 0 ? '−' : ''}${body}`;
  }
  return out || '0';
}
