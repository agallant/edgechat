/**
 * Exact answers about whole numbers, worked out on the device: number bases, Roman numerals,
 * numbers in words, prime factors, GCD and LCM, and check digits (card numbers, ISBNs, IBANs).
 * Every pattern names what it wants ("in hex", "roman numerals", "prime factors of", "is … a
 * valid ISBN"), so ordinary chat never lands here.
 */
import type { ToolAnswer } from './types';

export type Base = 2 | 8 | 10 | 16;

export type NumberIntent =
  | { kind: 'base'; digits: string; from: Base; to: Base }
  | { kind: 'to-roman'; value: number }
  | { kind: 'from-roman'; numeral: string }
  | { kind: 'words'; value: bigint }
  | { kind: 'factor'; value: number; question: 'factors' | 'prime' }
  | { kind: 'gcd' | 'lcm'; values: bigint[] }
  | { kind: 'check'; scheme: 'card' | 'isbn' | 'iban'; input: string };

const BASE_NAMES: Record<string, Base> = {
  binary: 2,
  bin: 2,
  'base 2': 2,
  base2: 2,
  octal: 8,
  oct: 8,
  'base 8': 8,
  base8: 8,
  decimal: 10,
  dec: 10,
  'base 10': 10,
  base10: 10,
  hex: 16,
  hexadecimal: 16,
  'base 16': 16,
  base16: 16,
};
const BASE_WORD = Object.keys(BASE_NAMES)
  .sort((a, b) => b.length - a.length)
  .join('|');
const DIGITS: Record<Base, RegExp> = { 2: /^[01]+$/, 8: /^[0-7]+$/, 10: /^\d+$/, 16: /^[\da-f]+$/i };
const PREFIX: Record<string, Base> = { '0b': 2, '0o': 8, '0x': 16 };
const LABEL: Record<Base, string> = { 2: 'binary', 8: 'octal', 10: 'decimal', 16: 'hex' };

/** Largest number the factoriser takes: trial division up to its square root stays instant. */
export const MAX_FACTOR = 1e14;
/** Words go up to the quintillions. */
const MAX_WORDS = 10n ** 21n - 1n;

const LEAD = /^(?:(?:what(?:'s| is)|whats|convert|show|write(?!\s+out\b)|give me|tell me|find|calculate|compute|please|can you|could you)\s+)+/i;
const TRAIL = /\s*[?.!]+$/;

export function detectNumbers(message: string): NumberIntent | null {
  const raw = message.trim().replace(TRAIL, '');
  if (!raw || raw.length > 120) return null;
  const s = raw.replace(LEAD, '').trim();
  return base(s) ?? roman(s) ?? words(s) ?? factor(s) ?? divisors(s) ?? check(s);
}

function base(s: string): NumberIntent | null {
  // "255 in hex", "0xff to decimal", "1010 binary to decimal", "ff from hex to binary"
  const m = new RegExp(
    `^(?:the\\s+)?(0[box])?([\\da-f]+)(?:\\s+(?:in|from)?\\s*(${BASE_WORD}))?\\s+(?:in|to|into|as)\\s+(${BASE_WORD})$`,
    'i',
  ).exec(s);
  if (!m) return null;
  const prefix = m[1]?.toLowerCase();
  const named = m[3] ? BASE_NAMES[m[3].toLowerCase()] : undefined;
  const to = BASE_NAMES[(m[4] ?? '').toLowerCase()];
  if (!to) return null;
  const fromPrefix = prefix ? PREFIX[prefix] : undefined;
  if (fromPrefix && named && fromPrefix !== named) return null;
  const from = fromPrefix ?? named ?? 10;
  const digits = (m[2] ?? '').toLowerCase();
  if (!DIGITS[from].test(digits) || digits.length > 64) return null;
  if (from === to && !prefix && !named) return null;
  return { kind: 'base', digits, from, to };
}

const ROMAN_RE = /^(?=[MDCLXVI])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/;

function roman(s: string): NumberIntent | null {
  let m = /^(?:the\s+)?(?:roman numerals? (?:for|of)\s+([\d,]+)|([\d,]+) (?:in|to|as|into) roman(?: numerals?)?)$/i.exec(s);
  if (m) {
    const value = Number((m[1] ?? m[2] ?? '').replace(/,/g, ''));
    return Number.isInteger(value) && value >= 1 && value <= 3999 ? { kind: 'to-roman', value } : null;
  }
  m = /^(?:the\s+)?(?:roman numeral\s+)?([mdclxvi]+)(?: in roman numerals?)? (?:in|to|as|into) (?:arabic|numbers?|decimal|digits)$|^(?:roman numeral|the roman numeral)\s+([mdclxvi]+)$/i.exec(s);
  if (m) {
    const written = m[1] ?? m[2] ?? '';
    // Without the words "roman numeral", only capitals count: "mix in numbers" isn't 1009.
    if (!/roman/i.test(s) && written !== written.toUpperCase()) return null;
    const numeral = written.toUpperCase();
    return ROMAN_RE.test(numeral) ? { kind: 'from-roman', numeral } : null;
  }
  return null;
}

function words(s: string): NumberIntent | null {
  const m = /^(?:how (?:do (?:you|i) )?(?:write|say|spell) )?(-?[\d,]+) (?:in|as|to|into) (?:english )?words$|^(?:spell out|write out|say) (-?[\d,]+)(?: in words)?$/i.exec(s);
  if (!m) return null;
  const text = (m[1] ?? m[2] ?? '').replace(/,/g, '');
  if (!/^-?\d{1,22}$/.test(text)) return null;
  const value = BigInt(text);
  return (value < 0n ? -value : value) <= MAX_WORDS ? { kind: 'words', value } : null;
}

function factor(s: string): NumberIntent | null {
  let m = /^(?:the )?(?:prime )?factori[sz]ation of ([\d,]+)$|^(?:the )?prime factors of ([\d,]+)$|^factori[sz]e ([\d,]+)$|^factor ([\d,]+)$/i.exec(s);
  let question: 'factors' | 'prime' = 'factors';
  if (!m) {
    m = /^is ([\d,]+) (?:a )?prime(?: number)?$/i.exec(s);
    question = 'prime';
  }
  if (!m) return null;
  const value = Number((m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').replace(/,/g, ''));
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_FACTOR) return null;
  return { kind: 'factor', value, question };
}

function divisors(s: string): NumberIntent | null {
  const m = /^(?:the )?(gcd|gcf|hcf|greatest common (?:divisor|factor)|highest common factor|lcm|least common multiple|lowest common multiple)\s*(?:of|for)?\s*\(?([\d,\s]+(?:and [\d,]+)?)\)?$/i.exec(s);
  if (!m) return null;
  const name = (m[1] ?? '').toLowerCase();
  const kind = name.startsWith('l') ? 'lcm' : 'gcd';
  // "12, 18 and 24", "12 and 18", "(12,18)". Thousands commas are ambiguous here, so commas separate.
  const parts = (m[2] ?? '').split(/\s*(?:,|\band\b|\s)\s*/).filter(Boolean);
  if (parts.length < 2 || parts.length > 20 || !parts.every((p) => /^\d{1,30}$/.test(p))) return null;
  const values = parts.map((p) => BigInt(p));
  if (values.some((v) => v === 0n)) return null;
  return { kind, values };
}

function check(s: string): NumberIntent | null {
  let m = /^(?:luhn(?: check)?|check(?: the)? luhn(?: of)?)\s+([\d\s-]+)$|^is ([\d\s-]+) (?:a )?valid (?:credit |debit |bank )?card(?: number)?$/i.exec(s);
  if (m) return cardIntent(m[1] ?? m[2] ?? '');
  m = /^(?:is (?:isbn:?\s*)?([\dxX\s-]+) (?:a )?valid isbn(?:-1[03])?|is isbn:?\s*([\dxX\s-]+) valid|(?:check|validate)(?: the)? isbn(?:-1[03])?:?\s*([\dxX\s-]+))$/i.exec(s);
  if (m) {
    const input = (m[1] ?? m[2] ?? m[3] ?? '').replace(/[\s-]/g, '').toUpperCase();
    return /^(?:\d{9}[\dX]|\d{13})$/.test(input) ? { kind: 'check', scheme: 'isbn', input } : null;
  }
  m = /^(?:is (?:iban:?\s*)?([a-z]{2}\d{2}[a-z\d\s]+?) (?:a )?valid iban|is iban:?\s*([a-z]{2}\d{2}[a-z\d\s]+?) valid|(?:check|validate)(?: the)? iban:?\s*([a-z]{2}\d{2}[a-z\d\s]+))$/i.exec(s);
  if (m) {
    const input = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\s/g, '').toUpperCase();
    return input.length >= 5 && input.length <= 34 ? { kind: 'check', scheme: 'iban', input } : null;
  }
  return null;
}

function cardIntent(text: string): NumberIntent | null {
  const input = text.replace(/[\s-]/g, '');
  return /^\d{8,19}$/.test(input) ? { kind: 'check', scheme: 'card', input } : null;
}

// ---- The maths ----

export function toRoman(n: number): string {
  const table: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
    [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let out = '';
  for (const [v, sym] of table) {
    while (n >= v) {
      out += sym;
      n -= v;
    }
  }
  return out;
}

export function fromRoman(numeral: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < numeral.length; i++) {
    const cur = v[numeral[i] ?? ''] ?? 0;
    const next = v[numeral[i + 1] ?? ''] ?? 0;
    total += cur < next ? -cur : cur;
  }
  return total;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion', 'quintillion'];

/** English words for a whole number, e.g. 1234 → "one thousand two hundred thirty-four". */
export function numberToWords(n: bigint): string {
  if (n < 0n) return `minus ${numberToWords(-n)}`;
  if (n === 0n) return 'zero';
  const groups: string[] = [];
  for (let scale = 0; n > 0n; scale++, n /= 1000n) {
    const chunk = Number(n % 1000n);
    if (!chunk) continue;
    const scaleWord = SCALES[scale];
    if (scaleWord === undefined) throw new RangeError('number too large');
    groups.unshift(`${hundreds(chunk)}${scaleWord ? ` ${scaleWord}` : ''}`);
  }
  return groups.join(' ');
}

function hundreds(n: number): string {
  const parts: string[] = [];
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
  const rest = n % 100;
  if (rest >= 20) parts.push(`${TENS[Math.floor(rest / 10)]}${rest % 10 ? `-${ONES[rest % 10]}` : ''}`);
  else if (rest) parts.push(ONES[rest] ?? '');
  return parts.join(' ');
}

/** Prime factors in ascending order, with repeats. 1 has none. */
export function primeFactors(n: number): number[] {
  const out: number[] = [];
  for (const p of [2, 3]) {
    while (n % p === 0) {
      out.push(p);
      n /= p;
    }
  }
  // Every prime above 3 is 6k ± 1.
  for (let p = 5; p * p <= n; p += 6) {
    for (const q of [p, p + 2]) {
      while (n % q === 0) {
        out.push(q);
        n /= q;
      }
    }
  }
  if (n > 1) out.push(n);
  return out;
}

export function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a;
}

export function lcm(a: bigint, b: bigint): bigint {
  return (a / gcd(a, b)) * b;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function isbnValid(isbn: string): boolean {
  if (isbn.length === 10) {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const c = isbn[i] ?? '';
      if (c === 'X' && i !== 9) return false;
      sum += (c === 'X' ? 10 : Number(c)) * (10 - i);
    }
    return sum % 11 === 0;
  }
  // ISBN-13s are EAN-13 codes in the Bookland ranges, 978 and 979.
  if (!/^97[89]/.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(isbn[i]) * (i % 2 ? 3 : 1);
  return sum % 10 === 0;
}

/**
 * IBAN lengths by country (the SWIFT registry); a country not listed fails the check. Only the
 * length, the characters and the MOD-97 check digits are tested, not each country's layout, so
 * a pass is described as that rather than as a real account.
 */
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21,
  CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18,
  FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23,
  IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27,
  MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28,
  PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27,
  SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

export type IbanResult = { valid: true; country: string } | { valid: false; reason: string };

export function checkIban(iban: string): IbanResult {
  const country = iban.slice(0, 2);
  const want = IBAN_LENGTHS[country];
  if (!want) return { valid: false, reason: `${country} isn't a country that uses IBANs` };
  if (iban.length !== want) return { valid: false, reason: `${country} IBANs have ${want} characters, not ${iban.length}` };
  if (!/^[A-Z]{2}\d{2}[A-Z\d]+$/.test(iban)) return { valid: false, reason: 'it has characters an IBAN cannot contain' };
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const c of rearranged) {
    const v = c >= 'A' ? String(c.charCodeAt(0) - 55) : c;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1 ? { valid: true, country } : { valid: false, reason: 'its check digits don’t match' };
}

// ---- Answers ----

const group = (n: bigint | number) => n.toLocaleString('en-US');

export function answerNumbers(intent: NumberIntent): ToolAnswer {
  switch (intent.kind) {
    case 'base': {
      const value = BigInt(baseLiteral(intent.digits, intent.from));
      const out = intent.to === 16 ? value.toString(16).toUpperCase() : value.toString(intent.to);
      const shown = intent.from === 16 ? intent.digits.toUpperCase() : intent.digits;
      const lead = `${shown} in ${LABEL[intent.from]} =`;
      const rows = ([2, 8, 10, 16] as Base[])
        .filter((b) => b !== intent.from && b !== intent.to)
        .map((b) => ({ label: titleCase(LABEL[b]), value: b === 16 ? value.toString(16).toUpperCase() : value.toString(b) }));
      return {
        tool: 'numbers',
        markdown: `${shown} (${LABEL[intent.from]}) = **${out}** in ${LABEL[intent.to]}`,
        card: { label: 'Number bases', lead, headline: out, sub: `in ${LABEL[intent.to]}`, rows },
      };
    }
    case 'to-roman': {
      const r = toRoman(intent.value);
      return {
        tool: 'numbers',
        markdown: `${group(intent.value)} in Roman numerals is **${r}**`,
        card: { label: 'Roman numerals', lead: `${group(intent.value)} =`, headline: r },
      };
    }
    case 'from-roman': {
      const n = fromRoman(intent.numeral);
      return {
        tool: 'numbers',
        markdown: `${intent.numeral} is **${group(n)}**`,
        card: { label: 'Roman numerals', lead: `${intent.numeral} =`, headline: group(n) },
      };
    }
    case 'words': {
      const w = numberToWords(intent.value);
      return {
        tool: 'numbers',
        markdown: `${group(intent.value)} in words: **${w}**`,
        card: { label: 'Number in words', lead: `${group(intent.value)} =`, headline: w },
      };
    }
    case 'factor': {
      const n = intent.value;
      const f = primeFactors(n);
      const prime = f.length === 1;
      const powers = factorPowers(f);
      if (intent.question === 'prime') {
        const headline = n === 1 ? 'No' : prime ? 'Yes' : 'No';
        const sub = n === 1 ? '1 is neither prime nor composite' : prime ? `${group(n)} is prime` : `${group(n)} = ${powers}`;
        return {
          tool: 'numbers',
          markdown: n === 1 ? '1 is **not prime** (it is neither prime nor composite).' : prime ? `**Yes**, ${group(n)} is prime.` : `**No**, ${group(n)} = ${powers}.`,
          card: { label: 'Prime check', lead: `Is ${group(n)} prime?`, headline, sub },
        };
      }
      const headline = n === 1 ? '1' : powers;
      return {
        tool: 'numbers',
        markdown: n === 1 ? '1 has no prime factors.' : prime ? `${group(n)} is prime.` : `${group(n)} = **${powers}**`,
        card: { label: 'Prime factors', lead: `${group(n)} =`, headline, sub: n === 1 ? 'no prime factors' : prime ? 'prime' : undefined },
      };
    }
    case 'gcd':
    case 'lcm': {
      const [first, ...rest] = intent.values;
      const result = rest.reduce(intent.kind === 'gcd' ? gcd : lcm, first ?? 1n);
      const name = intent.kind === 'gcd' ? 'Greatest common divisor' : 'Least common multiple';
      const list = intent.values.map(group).join(', ');
      return {
        tool: 'numbers',
        markdown: `${name} of ${list}: **${group(result)}**`,
        card: { label: intent.kind === 'gcd' ? 'GCD' : 'LCM', lead: `${intent.kind.toUpperCase()}(${list}) =`, headline: group(result), sub: name.toLowerCase() },
      };
    }
    case 'check':
      return checkAnswer(intent.scheme, intent.input);
  }
}

function checkAnswer(scheme: 'card' | 'isbn' | 'iban', input: string): ToolAnswer {
  let valid: boolean;
  let sub: string;
  const shown = scheme === 'iban' ? input.replace(/(.{4})(?=.)/g, '$1 ') : input;
  if (scheme === 'card') {
    valid = luhnValid(input);
    sub = valid ? 'passes the Luhn check (it may still not be a real card)' : 'fails the Luhn check, so it has a typo';
  } else if (scheme === 'isbn') {
    valid = isbnValid(input);
    sub = valid
      ? `a well-formed ISBN-${input.length}`
      : input.length === 13 && !/^97[89]/.test(input)
        ? 'ISBN-13s start with 978 or 979'
        : `the ISBN-${input.length} check digit doesn’t match`;
  } else {
    const r = checkIban(input);
    valid = r.valid;
    sub = r.valid ? `right length and check digits for a ${r.country} IBAN` : r.reason;
  }
  const what = { card: 'Card number', isbn: 'ISBN', iban: 'IBAN' }[scheme];
  const headline = valid ? 'Valid' : 'Not valid';
  return {
    tool: 'numbers',
    markdown: `${what} ${shown}: **${headline.toLowerCase()}** (${sub}).`,
    card: { label: `Check digits · ${what}`, lead: shown, headline, sub },
  };
}

function baseLiteral(digits: string, from: Base): string {
  return from === 10 ? digits : `${{ 2: '0b', 8: '0o', 16: '0x' }[from]}${digits}`;
}

function factorPowers(f: number[]): string {
  const counts = new Map<number, number>();
  for (const p of f) counts.set(p, (counts.get(p) ?? 0) + 1);
  return [...counts].map(([p, k]) => (k > 1 ? `${group(p)}${superscript(k)}` : group(p))).join(' × ');
}

function superscript(n: number): string {
  return String(n).replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(d)] ?? d);
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
