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
  const [c = 0, b = 0, a = 0] = add(l, scaled(r, -1));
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

/** Coefficients, lowest power first: [c, b, a] is a·x² + b·x + c. Degree two at most. */
type Poly = number[];

const CONSTANTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };
const FUNCTIONS = new Set(['sqrt', 'cbrt', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'ln', 'log', 'log10', 'log2', 'exp', 'round', 'floor', 'ceil', 'min', 'max']);

/** A sum, with terms that cancel to float noise (relative to what was added) set to exactly zero. */
function add(p: Poly, q: Poly): Poly {
  const out: Poly = [];
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const x = p[i] ?? 0;
    const y = q[i] ?? 0;
    const sum = x + y;
    // Only a few units of rounding error count as cancelling: 0.1x + 0.2x - 0.3x is 0, but
    // 1000000000001x - 1000000000000x is still x.
    // An overflow stays infinite (and is refused later) rather than "cancelling" to zero.
    out.push(Number.isFinite(sum) && Math.abs(sum) <= 8 * Number.EPSILON * Math.max(Math.abs(x), Math.abs(y)) ? 0 : sum);
  }
  return trim(out);
}

function scaled(p: Poly, k: number): Poly {
  return trim(p.map((v) => v * k));
}

function times(p: Poly, q: Poly): Poly | null {
  const out: Poly = [];
  for (const [i, x] of p.entries()) for (const [j, y] of q.entries()) out[i + j] = (out[i + j] ?? 0) + x * y;
  const r = trim(out.map((v) => v ?? 0));
  return r.length > 3 ? null : r;
}

function trim(p: Poly): Poly {
  const out = [...p];
  while (out.length > 1 && out[out.length - 1] === 0) out.pop();
  return out;
}

const constant = (p: Poly): number | null => (p.length === 1 ? (p[0] ?? 0) : null);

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
      out.push({ t: 'num', v: Number(num[0]) });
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
      p = q ? add(p, minus ? scaled(q, -1) : q) : null;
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
          if (k === null || k === 0) return null;
          p = scaled(p, 1 / k);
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
      return p && minus ? scaled(p, -1) : p;
    }
    return power();
  };
  const power = (): Poly | null => {
    const base = postfix();
    if (!base || !isOp('^')) return base;
    i++;
    const e = constant(unary() ?? [NaN, NaN]);
    if (e === null || !Number.isFinite(e)) return null;
    const k = constant(base);
    if (k !== null) return [Math.pow(k, e)];
    // A power of the variable needs a whole exponent, and the result must stay at degree two.
    if (!Number.isInteger(e) || e < 0 || e > 2) return null;
    let p: Poly | null = [1];
    for (let n = 0; n < e && p; n++) p = times(p, base);
    return p;
  };
  const postfix = (): Poly | null => {
    let p = primary();
    while (p && isOp('!')) {
      i++;
      const k = constant(p);
      if (k === null || !Number.isInteger(k) || k < 0 || k > 170) return null;
      let f = 1;
      for (let n = 2; n <= k; n++) f *= n;
      p = [f];
    }
    return p;
  };
  const primary = (): Poly | null => {
    const t = peek();
    if (!t) return null;
    i++;
    if (t.t === 'num') return [t.v];
    if (t.t === 'lp') {
      const p = expr();
      if (peek()?.t !== 'rp') return null;
      i++;
      return p;
    }
    if (t.t !== 'id') return null;
    if (t.v === variable) return [0, 1];
    if (t.v in CONSTANTS) return [CONSTANTS[t.v] ?? NaN];
    if (!FUNCTIONS.has(t.v) || peek()?.t !== 'lp') return null; // another letter: not one variable
    i++;
    // A function of a number is a number ("sqrt(2)x"); a function of the variable isn't a polynomial.
    const args: number[] = [];
    for (;;) {
      const a = expr();
      const k = a && constant(a);
      if (k === null || k === undefined) return null;
      args.push(k);
      const n = peek();
      i++;
      if (n?.t === 'rp') break;
      if (n?.t !== 'comma') return null;
    }
    // ", " and not ",": the calculator reads "5,100" as five thousand one hundred.
    const v = evaluate(`${t.v}(${args.map((a) => String(a)).join(', ')})`);
    return v === null ? null : [v];
  };
  const p = expr();
  return p && i === toks.length && p.every(Number.isFinite) ? p : null;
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
  const scale = Math.max(b * b, Math.abs(4 * a * c));
  if (Math.abs(d) <= 1e-12 * scale) return { kind: 'real', roots: [tidy(-b / (2 * a))] };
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
