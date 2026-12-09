/**
 * Linear and quadratic equations in one variable, solved on the device: "solve 2x + 3 = 11",
 * "x^2 - 5x + 6 = 0", "3(y - 2) = 2y + 1". Each side is read by the calculator's own parser
 * with the variable filled in, and the equation is fitted as a·x² + b·x + c = 0, then checked at
 * other points, so anything that isn't a polynomial of degree two or less is left to the model.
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
    .replace(/[?!.]+$/, '')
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
  const f = (v: number): number | null => {
    const sub = (side: string) => evaluate(side.toLowerCase().replace(standalone(variable, 'g'), `(${v})`));
    const l = sub(lhs);
    const r = sub(rhs);
    return l === null || r === null || !Number.isFinite(l) || !Number.isFinite(r) ? null : l - r;
  };
  const f0 = f(0);
  const f1 = f(1);
  const fm = f(-1);
  if (f0 === null || f1 === null || fm === null) return null;
  const c = clean(f0);
  const a = clean((f1 + fm) / 2 - f0);
  const b = clean((f1 - fm) / 2);
  // A polynomial of degree two or less fits at every other point too.
  for (const t of [2, -3, 0.5, 7]) {
    const got = f(t);
    const want = a * t * t + b * t + c;
    if (got === null || Math.abs(got - want) > 1e-9 * Math.max(1, Math.abs(want), Math.abs(got))) return null;
  }
  if (a === 0 && b === 0) {
    // "2 = 2" or "x = x" isn't worth answering unless asked to solve it.
    if (!m[1] && !m[2] && !m[4] && !/solve/i.test(s)) return null;
  }
  return { kind: 'equation', equation, variable, a, b, c };
}

function standalone(v: string, flags = ''): RegExp {
  return new RegExp(`(?<![a-z])${v}(?![a-z])`, flags);
}

/** Drop float noise from a fitted coefficient. */
function clean(v: number): number {
  const r = Number(v.toPrecision(12));
  return Math.abs(r) < 1e-12 ? 0 : r;
}

export type Solution =
  | { kind: 'all' }
  | { kind: 'none' }
  | { kind: 'real'; roots: number[] }
  | { kind: 'complex'; re: number; im: number };

export function solve(a: number, b: number, c: number): Solution {
  if (a === 0) {
    if (b === 0) return c === 0 ? { kind: 'all' } : { kind: 'none' };
    return { kind: 'real', roots: [clean(-c / b)] };
  }
  const d = b * b - 4 * a * c;
  const scale = Math.max(b * b, Math.abs(4 * a * c), 1);
  if (Math.abs(d) <= 1e-12 * scale) return { kind: 'real', roots: [clean(-b / (2 * a))] };
  if (d < 0) return { kind: 'complex', re: clean(-b / (2 * a)), im: clean(Math.sqrt(-d) / Math.abs(2 * a)) };
  // The form that avoids cancellation between -b and the square root.
  const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(d));
  const roots = [q / a, c / q].map(clean).sort((x, y) => x - y);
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
