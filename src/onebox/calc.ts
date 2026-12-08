/**
 * A calculator for questions like "what's 15% of 84?", "sqrt(2) * 3", "12 times 7" or "5!".
 * It parses the expression itself (no eval) and returns null for anything that isn't clearly
 * arithmetic, so normal sentences fall through to the language model.
 */

type Token =
  | { t: 'num'; v: number }
  | { t: 'op'; v: '+' | '-' | '*' | '/' | '^' | '%' | '!' | 'mod' }
  | { t: 'lp' }
  | { t: 'rp' }
  | { t: 'comma' }
  | { t: 'id'; v: string };

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  ln: Math.log,
  log: Math.log10,
  log10: Math.log10,
  log2: Math.log2,
  exp: Math.exp,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
};

const CONSTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };

// Words people use for operators, rewritten into symbols before tokenizing.
const WORDS: [RegExp, string][] = [
  [/\bmultiplied by\b|\btimes\b|×/g, '*'],
  [/\bdivided by\b|\bover\b|÷/g, '/'],
  [/\bplus\b|\badded to\b/g, '+'],
  [/\bminus\b|\bless\b/g, '-'],
  [/\bto the power of\b|\bto the\b|\braised to\b/g, '^'],
  [/\bmodulo\b|\bmod\b/g, ' mod '],
  [/\bsquared\b/g, '^2'],
  [/\bcubed\b/g, '^3'],
  [/\bsquare root of\b/g, 'sqrt '],
  [/\bcube root of\b/g, 'cbrt '],
  [/\bpercent\b/g, '%'],
  [/−/g, '-'],
  [/\*\*/g, '^'],
];

function tokenize(src: string): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] ?? '';
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d[\d,]*(\.\d+)?|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) {
      // Thousands separators: "1,000" but not "1,2" (that's two arguments).
      const raw = num[0];
      if (raw.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?(e[+-]?\d+)?$/i.test(raw)) {
        const first = /^\d+(\.\d+)?/.exec(raw)?.[0] ?? raw;
        out.push({ t: 'num', v: Number(first) });
        i += first.length;
        continue;
      }
      out.push({ t: 'num', v: Number(raw.replace(/,/g, '')) });
      i += raw.length;
      continue;
    }
    if ('+-*/^%!'.includes(c)) {
      out.push({ t: 'op', v: c as '+' });
      i++;
      continue;
    }
    if (c === '(' || c === '[') {
      out.push({ t: 'lp' });
      i++;
      continue;
    }
    if (c === ')' || c === ']') {
      out.push({ t: 'rp' });
      i++;
      continue;
    }
    if (c === ',') {
      out.push({ t: 'comma' });
      i++;
      continue;
    }
    const id = /^[a-zπ][a-z0-9]*/i.exec(src.slice(i));
    if (id) {
      const word = id[0].toLowerCase();
      if (word === 'mod') out.push({ t: 'op', v: 'mod' });
      else if (word === 'x' && out.length && (out.at(-1)?.t === 'num' || out.at(-1)?.t === 'rp')) {
        out.push({ t: 'op', v: '*' }); // "3 x 4"
      } else out.push({ t: 'id', v: word });
      i += id[0].length;
      continue;
    }
    return null;
  }
  return out;
}

class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): number {
    const v = this.expr();
    if (this.i !== this.tokens.length) throw new Error('trailing input');
    return v;
  }

  private peek(): Token | undefined {
    return this.tokens[this.i];
  }

  private isOp(...ops: string[]): boolean {
    const t = this.peek();
    return t?.t === 'op' && ops.includes(t.v);
  }

  private expr(): number {
    let v = this.term();
    while (this.isOp('+', '-')) {
      const op = (this.tokens[this.i++] as { v: string }).v;
      // "50 + 10%" means 50 plus 10% of 50, as on a pocket calculator.
      const rhs = this.term(v);
      v = op === '+' ? v + rhs : v - rhs;
    }
    return v;
  }

  /** `base` is the left operand of a + or -, for "x + n%" style percentages. */
  private term(base?: number): number {
    let v = this.unary(base);
    for (;;) {
      if (this.isOp('*', '/', 'mod')) {
        const op = (this.tokens[this.i++] as { v: string }).v;
        const rhs = this.unary();
        if (op === '*') v *= rhs;
        else if (op === '/') v /= rhs;
        else v = ((v % rhs) + rhs) % rhs;
      } else if (this.peek()?.t === 'lp' || this.peek()?.t === 'id' || this.peek()?.t === 'num') {
        // Implicit multiplication: "2(3+4)", "2pi", "3 sqrt 4".
        v *= this.power();
      } else return v;
    }
  }

  /** Unary minus binds looser than ^, so -2^2 is -4. */
  private unary(base?: number): number {
    if (this.isOp('-')) {
      this.i++;
      return -this.unary(base);
    }
    if (this.isOp('+')) {
      this.i++;
      return this.unary(base);
    }
    return this.power(base);
  }

  private power(base?: number): number {
    const v = this.postfix(base);
    if (this.isOp('^')) {
      this.i++;
      return v ** this.unary(); // right-associative; allows 2^-1
    }
    return v;
  }

  private postfix(base?: number): number {
    let v = this.primary();
    for (;;) {
      if (this.isOp('!')) {
        this.i++;
        v = factorial(v);
      } else if (this.isOp('%')) {
        this.i++;
        // "15% of 84" is handled by the "of" rewrite; a bare n% is n/100, or n% of the base
        // when it ends the term ("50 + 10%"), but not when more follows ("50 + 10% of 200").
        v = base !== undefined && !this.termContinues() ? (base * v) / 100 : v / 100;
      } else return v;
    }
  }

  /** Whether the next token extends the current term (a factor follows). */
  private termContinues(): boolean {
    const t = this.peek()?.t;
    return this.isOp('*', '/', 'mod', '^', '!') || t === 'lp' || t === 'id' || t === 'num';
  }

  private primary(): number {
    const t = this.tokens[this.i++];
    if (!t) throw new Error('unexpected end');
    if (t.t === 'num') return t.v;
    if (t.t === 'lp') {
      const v = this.expr();
      if (this.tokens[this.i++]?.t !== 'rp') throw new Error('missing )');
      return v;
    }
    if (t.t === 'id') {
      if (t.v in CONSTS) return CONSTS[t.v] as number;
      const fn = FUNCS[t.v];
      if (!fn) throw new Error(`unknown ${t.v}`);
      if (this.peek()?.t === 'lp') {
        this.i++;
        const args = [this.expr()];
        while (this.peek()?.t === 'comma') {
          this.i++;
          args.push(this.expr());
        }
        if (this.tokens[this.i++]?.t !== 'rp') throw new Error('missing )');
        return fn(...args);
      }
      // "sqrt 16", "sin pi"
      return fn(this.power());
    }
    throw new Error('unexpected token');
  }
}

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > 170) return NaN;
  let r = 1;
  for (let k = 2; k <= n; k++) r *= k;
  return r;
}

/** Evaluate an arithmetic expression; null if it doesn't parse. */
export function evaluate(expression: string): number | null {
  let src = expression.toLowerCase();
  for (const [re, rep] of WORDS) src = src.replace(re, rep);
  // "15% of 84" -> "15% * 84"; "half of 10" -> "0.5 * 10".
  src = src.replace(/%\s*of\b/g, '% *').replace(/\bhalf of\b/g, '0.5 *').replace(/\bof\b/g, '*');
  const tokens = tokenize(src);
  if (!tokens?.length) return null;
  try {
    const v = new Parser(tokens).parse();
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

const LEAD =
  /^(?:(?:hey|ok|okay|so|please|pls)[,\s]+)*(?:what(?:'s| is| are)|whats|calculate|compute|evaluate|solve|work out|how much is|tell me|can you (?:calculate|compute|work out)|find)\s+/i;
const TRAIL = /\s*(?:\?|=|\.|please|for me)+\s*$/i;

export interface CalcResult {
  expression: string;
  value: number;
}

/**
 * If the message is a calculation, its expression and value. Requires at least one operator or
 * function so a bare number ("42") or a year ("what is 1984") isn't treated as math.
 */
export function detectCalc(message: string): CalcResult | null {
  let text = message.trim();
  if (text.length > 200) return null;
  text = text.replace(LEAD, '').replace(TRAIL, '').trim();
  if (!text) return null;
  // Percent questions phrased in words.
  const pctOf = /^(\d[\d,.]*)\s+is\s+what\s+(?:percent|%)\s+of\s+(\d[\d,.]*)$/i.exec(text);
  if (pctOf) {
    const a = Number(pctOf[1]?.replace(/,/g, ''));
    const b = Number(pctOf[2]?.replace(/,/g, ''));
    if (b) return { expression: `${pctOf[1]} / ${pctOf[2]} × 100%`, value: (a / b) * 100 };
  }
  const tip = /^(?:an?\s+)?(\d[\d.]*)\s*%\s*tip\s+(?:on|for)\s+\$?(\d[\d,.]*)$/i.exec(text);
  if (tip) {
    return { expression: `${tip[1]}% of ${tip[2]}`, value: (Number(tip[1]) / 100) * Number(tip[2]?.replace(/,/g, '')) };
  }
  // Must look like math: digits/constants plus an operator, function or percent.
  const words = text.toLowerCase();
  const hasOp =
    /[+\-*/^%!×÷−]|\*\*/.test(words) ||
    /\d\s*(?:x\s*\d|pi\b|π|tau\b)/.test(words) ||
    /\b(plus|minus|times|multiplied|divided|over|squared|cubed|power|mod|modulo|square root|cube root|percent|of)\b/.test(words) ||
    new RegExp(`\\b(${Object.keys(FUNCS).join('|')})\\s*[(\\d]`).test(words);
  if (!hasOp || !/[\dπ]|\bpi\b/.test(words)) return null;
  // Too many letters left over means it's a sentence, not an expression.
  const leftover = words
    // Letters glued to digits ("2pi", "3x4") still count as words here, hence no \b.
    .replace(/(?<![a-z])(plus|minus|times|multiplied by|divided by|over|squared|cubed|to the power of|to the|raised to|mod|modulo|square root of|cube root of|percent|of|half|x|pi|e|tau)(?![a-z])/g, '')
    .replace(new RegExp(`(?<![a-z])(${Object.keys(FUNCS).join('|')})(?![a-z])`, 'g'), '')
    .replace(/[^a-z]/g, '');
  if (leftover.length > 0) return null;
  const value = evaluate(text);
  if (value === null) return null;
  return { expression: text, value };
}

/** Format a result without float noise: 0.1+0.2 -> 0.3, big numbers grouped. */
export function formatNumber(v: number, significant = 12): string {
  if (Number.isInteger(v) && Math.abs(v) < 1e21) return v.toLocaleString('en-US');
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 1e-6 || abs >= 1e21)) return v.toExponential(Math.min(significant, 6)).replace(/\.?0+e/, 'e');
  return Number(v.toPrecision(significant)).toLocaleString('en-US', { maximumFractionDigits: 10 });
}
