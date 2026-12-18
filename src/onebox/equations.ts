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
  /** The discriminant computed exactly, when all three coefficients are exact fractions. */
  disc?: ExactDisc;
}

/**
 * The exact sign of b² − 4ac, and its value as a float after dividing by the square of the largest
 * coefficient, the scale solve() works at (so 1e200x² = 1e200 doesn't overflow it).
 */
export interface ExactDisc {
  sign: number;
  value: number;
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
  const coefs = add(l, negated(r));
  // A float coefficient that can't be told apart from zero (sqrt(2)^2 − 2) is left to the model.
  if (coefs.some(uncertain)) return null;
  const [cc = ZERO, bc = ZERO, ac = ZERO] = coefs;
  const [c, b, a] = [cc, bc, ac].map(valueOf) as [number, number, number];
  let disc: ExactDisc | undefined;
  if ('n' in ac && 'n' in bc && 'n' in cc) {
    const d = plus(product(bc, bc), negate(product(product({ n: 4n, d: 1n }, ac), cc)));
    // The exact coefficient largest in size, to scale the discriminant by its square.
    const big = [ac, bc, cc].reduce((x, y) => (abs(y.n) * x.d > abs(x.n) * y.d ? y : x));
    if ('n' in d && big.n !== 0n) disc = { sign: d.n === 0n ? 0 : d.n > 0n ? 1 : -1, value: divide(d.n * big.d * big.d, d.d * big.n * big.n) };
  }
  if (![a, b, c].every(Number.isFinite)) return null;
  // Coefficients so far apart that scaling them would underflow one to zero (1e-200x² = 1e200)
  // are left to the model rather than answered wrongly.
  const largest = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  if ([a, b, c].some((v) => v !== 0 && Math.abs(v) / largest < 1e-150)) return null;
  // So is a nonzero exact discriminant too small for a float once scaled (x² + 2x + 1 + 1e-400 = 0):
  // its sign is known but not the size of the roots' spread.
  if (disc && disc.sign !== 0 && !(Number.isFinite(disc.value) && Math.abs(disc.value) >= MIN_NORMAL)) return null;
  if (a === 0 && b === 0) {
    // "2 = 2" or "x = x" isn't worth answering unless asked to solve it.
    if (!m[1] && !m[2] && !m[4] && !/solve/i.test(s)) return null;
  }
  return { kind: 'equation', equation, variable, a, b, c, ...(disc && { disc }) };
}

function standalone(v: string, flags = ''): RegExp {
  return new RegExp(`(?<![a-z])${v}(?![a-z])`, flags);
}

// ---- Reading a side as a polynomial ----

/**
 * A coefficient is either an exact fraction, for anything built from written numbers with + − × ÷,
 * whole powers and factorials, or a float with a bound on its rounding error, for anything that
 * went through pi, a root or another function. Exact fractions never lose a digit, so
 * 0.1x + 0.2x − 0.3x is exactly zero and 9007199254740993 − 9007199254740992 is exactly 1. A
 * float sum cancels to zero only when it lies within its own error bound.
 */
type Coef = { n: bigint; d: bigint } | { v: number; e: number };
/** Coefficients, lowest power first: [c, b, a] is a·x² + b·x + c. Degree two at most. */
type Poly = Coef[];

const U = Number.EPSILON / 2;
const MIN_NORMAL = 2.2250738585072014e-308;
/** Fractions larger than this many bits are given up on, so a hostile input can't stall the page. */
const MAX_BITS = 4096;

const ZERO: Coef = { n: 0n, d: 1n };
const ONE: Coef = { n: 1n, d: 1n };

const abs = (a: bigint) => (a < 0n ? -a : a);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
const bits = (a: bigint) => abs(a).toString(2).length;

/** A normalized fraction, or its float value once it grows past MAX_BITS. */
function fraction(n: bigint, d: bigint): Coef {
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  n /= g;
  d /= g;
  if (bits(n) > MAX_BITS || bits(d) > MAX_BITS) return float({ n, d });
  return { n, d };
}

/** n / d to the nearest float (to within an ulp or so), however large either is. */
function divide(n: bigint, d: bigint): number {
  if (n === 0n) return 0;
  const shift = bits(n) - bits(d) - 64;
  const q = shift > 0 ? n / (d << BigInt(shift)) : (n << BigInt(-shift)) / d;
  // In two steps: 2^shift alone can underflow to zero (or overflow) when the result itself is a
  // normal float, as for 1/10^306.
  const half = Math.trunc(shift / 2);
  return Number(q) * 2 ** half * 2 ** (shift - half);
}

/**
 * A coefficient as a float with its error bound. A nonzero value too small for a float (1e-400)
 * becomes NaN, which is refused at the end, rather than zero.
 */
function float(c: Coef): { v: number; e: number } {
  if ('v' in c) return c;
  const v = divide(c.n, c.d);
  if (c.n !== 0n && (v === 0 || Math.abs(v) < MIN_NORMAL)) return { v: NaN, e: 0 };
  const exactly = c.d === 1n && Number.isSafeInteger(v) && BigInt(v) === c.n;
  return { v, e: exactly ? 0 : 2 * Math.abs(v) * U };
}

/** A float result, with its error grown by one rounding, and NaN for an underflow. */
function rounded(v: number, e: number, ...inputs: number[]): Coef {
  if ((v === 0 && inputs.length > 0 && inputs.every((x) => x !== 0)) || (v !== 0 && Math.abs(v) < MIN_NORMAL)) return { v: NaN, e: 0 };
  return { v, e: e + Math.abs(v) * U };
}

/** Known to be zero: an exact zero, or a float zero with no error. */
const isZero = (c: Coef) => ('n' in c ? c.n === 0n : c.v === 0 && c.e === 0);
/** A float that can't be told apart from zero. */
const uncertain = (c: Coef) => 'v' in c && c.e > 0 && Math.abs(c.v) <= c.e;
const finite = (c: Coef): boolean => 'n' in c || (Number.isFinite(c.v) && Number.isFinite(c.e));

/** A written number, exactly: "0.1" is 1/10 and "1e-400" is 1/10^400. */
function literal(text: string): Coef {
  const m = /^(\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(text);
  const exp = Number(m?.[3] ?? 0) - (m?.[2] ?? '').length;
  // Past 10^±1000 it is a float, which overflows (and is refused) or underflows (and is refused).
  if (!m || Math.abs(exp) > 1000) return rounded(Number(text), 0, /[1-9]/.test(m?.[1] ?? '') || /[1-9]/.test(m?.[2] ?? '') ? 1 : 0);
  const digits = BigInt(`${m[1] ?? ''}${m[2] ?? ''}` || '0');
  return exp >= 0 ? fraction(digits * 10n ** BigInt(exp), 1n) : fraction(digits, 10n ** BigInt(-exp));
}

function plus(a: Coef, b: Coef): Coef {
  if ('n' in a && 'n' in b) return fraction(a.n * b.d + b.n * a.d, a.d * b.d);
  const x = float(a);
  const y = float(b);
  // Never snapped to zero: a float sum within its own error of zero (pi·x − pi·x) stays uncertain,
  // and the equation is refused if it matters. An overflow stays infinite and is refused too.
  return rounded(x.v + y.v, x.e + y.e);
}

function product(a: Coef, b: Coef): Coef {
  if ('n' in a && 'n' in b) return fraction(a.n * b.n, a.d * b.d);
  const x = float(a);
  const y = float(b);
  return rounded(x.v * y.v, Math.abs(x.v) * y.e + Math.abs(y.v) * x.e + x.e * y.e, x.v, y.v);
}

function negate(c: Coef): Coef {
  return 'n' in c ? { n: -c.n, d: c.d } : { v: -c.v, e: c.e };
}

/** a / k, or null if k is or could be zero. */
function quotient(a: Coef, k: Coef): Coef | null {
  if ('n' in k) {
    if (k.n === 0n) return null;
    if ('n' in a) return fraction(a.n * k.d, a.d * k.n);
  }
  const x = float(a);
  const y = float(k);
  if (y.v === 0 || Math.abs(y.v) <= y.e) return null;
  const v = x.v / y.v;
  return rounded(v, (x.e + Math.abs(v) * y.e) / Math.abs(y.v), x.v);
}

/** base^exp for two constants: exact for a whole exponent of a fraction, otherwise a float. */
function raised(base: Coef, exp: Coef): Coef | null {
  if ('n' in base && 'n' in exp && exp.d === 1n && abs(exp.n) <= 1000n && bits(base.n) * Number(abs(exp.n)) <= MAX_BITS && bits(base.d) * Number(abs(exp.n)) <= MAX_BITS) {
    const p = abs(exp.n);
    if (exp.n < 0n) return base.n === 0n ? null : fraction(base.d ** p, base.n ** p);
    return fraction(base.n ** p, base.d ** p);
  }
  const b = float(base);
  const e = float(exp);
  // A negative base has a real power only for a whole exponent, which an inexact one isn't known to be.
  if (b.v < 0 && !('n' in exp && exp.d === 1n)) return null;
  // At a zero base the power jumps (0^0 is 1, 0^positive is 0, 0^negative has none): a base that
  // could be zero must be exactly zero, and its exponent known to be positive.
  if (b.v === 0 || Math.abs(b.v) <= b.e) {
    if (b.e > 0 || b.v !== 0 || !(e.v - e.e > 0)) return null;
    return ZERO;
  }
  const v = Math.pow(b.v, e.v);
  // Error carried through from the base and the exponent, plus the rounding of pow itself.
  const carried = Math.abs(v) * (Math.abs(e.v) * (b.e / Math.abs(b.v || 1)) + Math.abs(Math.log(Math.abs(b.v) || 1)) * e.e);
  return rounded(v, carried + Math.abs(v) * U, b.v);
}

const CONSTANTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };
const FUNCTIONS = new Set(['sqrt', 'cbrt', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'ln', 'log', 'log10', 'log2', 'exp', 'round', 'floor', 'ceil', 'min', 'max']);

const compare = (a: { n: bigint; d: bigint }, b: { n: bigint; d: bigint }) => a.n * b.d - b.n * a.d;

/** A function of constants: exact where it can be (abs, min, max, rounding, perfect roots). */
function applied(name: string, args: Coef[]): Coef | null {
  const fractions = args.every((a) => 'n' in a) ? (args as { n: bigint; d: bigint }[]) : null;
  const [first] = fractions ?? [];
  if (fractions && first) {
    if (name === 'abs' && fractions.length === 1) return { n: abs(first.n), d: first.d };
    if ((name === 'min' || name === 'max') && fractions.length > 0) {
      return fractions.reduce((best, a) => ((name === 'min' ? compare(a, best) < 0n : compare(a, best) > 0n) ? a : best));
    }
    if ((name === 'floor' || name === 'ceil' || name === 'round') && fractions.length === 1) {
      const { n, d } = first;
      const floor = n >= 0n ? n / d : -((-n + d - 1n) / d);
      if (name === 'floor') return fraction(floor, 1n);
      if (name === 'ceil') return fraction(floor * d === n ? floor : floor + 1n, 1n);
      // Halves round up, as Math.round does.
      return fraction(2n * (n - floor * d) >= d ? floor + 1n : floor, 1n);
    }
  }
  // ", " and not ",": the calculator reads "5,100" as five thousand one hundred.
  const floats = args.map(float);
  // A rounding function jumps at its thresholds: refuse an argument whose error spans one.
  if (name === 'floor' || name === 'ceil' || name === 'round') {
    const [{ v, e } = { v: NaN, e: 0 }] = floats;
    // The nearest threshold: a half for round, a whole number for floor and ceil.
    const threshold = name === 'round' ? Math.round(v - 0.5) + 0.5 : Math.round(v);
    if (Math.abs(v - threshold) <= e) return null;
  }
  // tan has a pole at every odd multiple of pi/2: refuse an argument whose interval holds one
  // (tan(pi/2) + 1e17 too, where the sum would otherwise look safely nonzero).
  if (name === 'tan') {
    const [{ v, e } = { v: NaN, e: 0 }] = floats;
    const pole = (Math.round(v / Math.PI - 0.5) + 0.5) * Math.PI;
    // The pole itself is only known to within the rounding of pi times its multiple.
    if (Math.abs(v - pole) <= e + 4 * Math.abs(pole) * U) return null;
  }
  const call = (vs: number[]) => evaluate(`${name}(${vs.map(String).join(', ')})`);
  const raw = call(floats.map(({ v }) => v));
  if (raw === null) return null;
  // Evaluate at both ends of each argument's error interval too. An end outside the function's
  // domain (asin(1 + 1e-20), sqrt of an uncertain zero) is refused, and an interval across a pole
  // (tan(pi/2)) spreads so wide that the value can't be told from zero, which is refused later.
  let spread = 0;
  for (const [i, { v, e }] of floats.entries()) {
    if (!e) continue;
    let widest = e * (1 + Math.abs(raw) / Math.abs(v || 1));
    for (const end of [v - e, v + e]) {
      const y = call(floats.map((f, j) => (j === i ? end : f.v)));
      if (y === null) return null;
      widest = Math.max(widest, Math.abs(y - raw));
    }
    spread += widest;
  }
  // A perfect root of an exact number is exact: sqrt(4) is 2.
  if (fractions && first && (name === 'sqrt' || name === 'cbrt') && first.d === 1n && Number.isSafeInteger(raw)) {
    const r = BigInt(raw);
    if ((name === 'sqrt' ? r * r : r * r * r) === first.n) return fraction(r, 1n);
  }
  // Only exp can underflow to an exact zero; round(0.4) = 0 is a real zero.
  return rounded(raw, spread + Math.abs(raw) * 3 * U, ...(name === 'exp' ? [1] : []));
}

function add(p: Poly, q: Poly): Poly {
  const out: Poly = [];
  for (let i = 0; i < Math.max(p.length, q.length); i++) out.push(plus(p[i] ?? ZERO, q[i] ?? ZERO));
  return trim(out);
}

const negated = (p: Poly): Poly => p.map(negate);

function times(p: Poly, q: Poly): Poly | null {
  const out: Poly = [];
  for (const [i, x] of p.entries()) for (const [j, y] of q.entries()) out[i + j] = plus(out[i + j] ?? ZERO, product(x, y));
  const r = trim(out.map((c) => c ?? ZERO));
  return r.length > 3 ? null : r;
}

function trim(p: Poly): Poly {
  const out = [...p];
  while (out.length > 1 && isZero(out[out.length - 1] ?? ZERO)) out.pop();
  return out;
}

const constant = (p: Poly): Coef | null => (p.length === 1 ? (p[0] ?? ZERO) : null);

/** The float value of a finished coefficient. */
const valueOf = (c: Coef): number => float(c).v;

type Tok = { t: 'num'; v: string } | { t: 'op'; v: string } | { t: 'id'; v: string } | { t: 'lp' } | { t: 'rp' } | { t: 'comma' };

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
      out.push({ t: 'num', v: num[0] });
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
          const divided: Poly = [];
          for (const c of p) {
            const r = k && quotient(c, k);
            if (!r) return null;
            divided.push(r);
          }
          p = trim(divided);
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
    const e = exponent && constant(exponent);
    if (!e || !finite(e)) return null;
    const k = constant(base);
    if (k) {
      const r = raised(k, e);
      return r ? [r] : null;
    }
    // A power of the variable needs a whole exponent, and the result must stay at degree two.
    if (!('n' in e) || e.d !== 1n || e.n < 0n || e.n > 2n) return null;
    let p: Poly | null = [ONE];
    for (let n = 0n; n < e.n && p; n++) p = times(p, base);
    return p;
  };
  const postfix = (): Poly | null => {
    let p = primary();
    while (p && isOp('!')) {
      i++;
      const c = constant(p);
      if (!c || !('n' in c) || c.d !== 1n || c.n < 0n || c.n > 170n) return null;
      let f = 1n;
      for (let n = 2n; n <= c.n; n++) f *= n;
      p = [fraction(f, 1n)];
    }
    return p;
  };
  const primary = (): Poly | null => {
    const t = peek();
    if (!t) return null;
    i++;
    if (t.t === 'num') return [literal(t.v)];
    if (t.t === 'lp') {
      const p = expr();
      if (peek()?.t !== 'rp') return null;
      i++;
      return p;
    }
    if (t.t !== 'id') return null;
    if (t.v === variable) return [ZERO, ONE];
    if (t.v in CONSTANTS) {
      const v = CONSTANTS[t.v] ?? NaN;
      return [{ v, e: Math.abs(v) * U }];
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
    const r = applied(t.v, args);
    return r ? [r] : null;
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

export function solve(a0: number, b0: number, c0: number, given?: ExactDisc): Solution {
  let exact = given;
  // Scale so the largest coefficient is 1: multiplying an equation through by a constant
  // (0.0000001x² = 0.0000001, 1e200x² = 1e200) must not change its roots, and nothing overflows.
  const m = Math.max(Math.abs(a0), Math.abs(b0), Math.abs(c0));
  if (m === 0) return { kind: 'all' };
  const [a, b, c] = [a0 / m, b0 / m, c0 / m];
  if (a === 0) {
    if (b === 0) return { kind: 'none' };
    return { kind: 'real', roots: [tidy(-c / b)] };
  }
  let d = b * b - 4 * a * c;
  // With exact coefficients the discriminant's sign is known exactly, and its value comes from the
  // exact one (x² + 100000000x + 2500000000000001 = 0 has b² − 4ac = −4, so complex roots).
  // An exact discriminant whose size was lost to underflow is no use: fall back to the floats.
  if (exact && exact.sign !== 0 && !(Number.isFinite(exact.value) && Math.sign(exact.value) === exact.sign)) exact = undefined;
  if (exact && exact.sign !== 0) d = exact.value;
  // Otherwise a repeated root only when the discriminant is within its own rounding error of zero
  // (a few ulps of b² and 4ac, after scaling), so x² + 2x + 1.0000000000005 = 0 is complex.
  const repeated = exact ? exact.sign === 0 : Math.abs(d) <= 8 * Number.EPSILON * (b * b + Math.abs(4 * a * c));
  if (repeated) return { kind: 'real', roots: [tidy(-b / (2 * a))] };
  if (d < 0) return { kind: 'complex', re: tidy(-b / (2 * a)), im: tidy(Math.sqrt(-d) / Math.abs(2 * a)) };
  // The form that avoids cancellation between -b and the square root.
  const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(d));
  const roots = [q / a, c / q].map(tidy).sort((x, y) => x - y);
  return { kind: 'real', roots };
}

const fmt = (v: number) => formatNumber(v, 10);

/** Roots as text, with more digits when two different roots would otherwise read the same. */
function distinct(roots: number[]): string[] {
  const plain = roots.map(fmt);
  if (new Set(plain).size === plain.length) return plain;
  for (let digits = 12; digits <= 17; digits++) {
    const precise = roots.map((r) => Number(r.toPrecision(digits)).toExponential(digits - 1).replace(/\.?0+e/, 'e'));
    if (new Set(precise).size === precise.length) return precise;
  }
  return plain;
}

export function answerEquation(intent: EquationIntent): ToolAnswer {
  const { variable: x, a, b, c } = intent;
  const sol = solve(a, b, c, intent.disc);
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
      headline = `${x} = ${distinct(sol.roots).join(' or ')}`;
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
