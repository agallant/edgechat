/** Coin flips, dice and random picks, using the platform's cryptographic RNG. */

export type RandomIntent =
  | { kind: 'coin'; count: number }
  | { kind: 'dice'; count: number; sides: number }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'pick'; options: string[] }
  | { kind: 'password'; length: number; symbols: boolean }
  | { kind: 'uuid'; count: number };

export function detectRandom(message: string): RandomIntent | null {
  const s = message.trim().toLowerCase().replace(/[?!.]+$/, '');
  let m = /^(?:please )?(?:flip|toss) (a|one|two|three|\d+) coins?$|^(?:heads or tails)$/.exec(s);
  if (m) return { kind: 'coin', count: wordNum(m[1] ?? 'a') };
  m = /^(?:please )?roll (?:(a|an|one|two|three|\d+) )?(?:(?:(\d+)-sided )?dic?e|d(\d+))$|^roll (\d*)d(\d+)$/.exec(s);
  if (m) {
    if (m[5]) return dice(m[4] ? Number(m[4]) : 1, Number(m[5]));
    return dice(wordNum(m[1] ?? 'a'), Number(m[2] ?? m[3] ?? 6));
  }
  m = /^(?:give me |pick |choose |generate )?(?:a )?random (?:number|integer) (?:between|from) (-?\d+) (?:and|to|-) (-?\d+)$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const min = Math.min(a, b);
    const max = Math.max(a, b);
    // The sampler draws 32 bits; wider ranges go to the model.
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max - min + 1 > MAX_RANGE) return null;
    return { kind: 'number', min, max };
  }
  m = PASSWORD.exec(s);
  // A verb, an adjective or a length makes it a request; "password" alone is just a word.
  if (m && (m[1] || m[2] || m[3] || m[4] || m[5])) {
    const length = Number(m[3] ?? m[4] ?? m[5] ?? 20);
    if (length < 8 || length > 128) return null;
    return { kind: 'password', length, symbols: !m[6] };
  }
  m = /^(?:generate |make |create |give me |new )(?:an? |one )?(?:(\d+) )?(?:random |new )?(?:uuids?|guids?)(?: v4)?$|^uuid$/.exec(s);
  if (m) {
    const count = Number(m[1] ?? 1);
    if (count < 1 || count > 20) return null;
    return { kind: 'uuid', count };
  }
  m = /^(?:pick|choose) (?:one|between|from)?:?\s*(.+)$/.exec(s);
  if (m) {
    const options = (m[1] ?? '')
      .split(/,\s*|\s+or\s+/)
      .map((o) => o.trim())
      .filter(Boolean);
    if (options.length >= 2 && options.length <= 20) return { kind: 'pick', options };
  }
  return null;
}

function dice(count: number, sides: number): RandomIntent | null {
  if (count < 1 || count > 100 || sides < 2 || sides > 1000) return null;
  return { kind: 'dice', count, sides };
}

function wordNum(w: string): number {
  return { a: 1, an: 1, one: 1, two: 2, three: 3 }[w] ?? Math.min(Number(w) || 1, 100);
}

const MAX_RANGE = 0x1_0000_0000;

const PASSWORD =
  /^(?:(generate|make|create|give me|suggest|new) )?(?:an? |one )?((?:(?:strong|secure|random|new) )+)?(?:(\d+)[- ](?:character|char) )?password(?: (?:of|with) (\d+) (?:characters|chars|letters)| (\d+) (?:characters|chars) long)?( without symbols| with no symbols| (?:with )?letters and (?:numbers|digits) only)?$/;

/** Uniform integer in [min, max] without modulo bias. The range may hold at most 2^32 values. */
export function randomInt(min: number, max: number): number {
  const range = max - min + 1;
  if (range <= 1) return min;
  if (range > MAX_RANGE) throw new RangeError('range too large');
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  for (;;) {
    crypto.getRandomValues(buf);
    const v = buf[0] ?? 0;
    if (v < limit) return min + (v % range);
  }
}

const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGIT = '23456789';
const SYMBOL = '!#$%&*+-=?@^_~';

/**
 * A password from the cryptographic RNG, with at least one of each kind of character. Letters and
 * digits that are easy to misread (l, I, O, 0, 1) are left out.
 */
export function makePassword(length: number, symbols = true): string {
  const sets = symbols ? [LOWER, UPPER, DIGIT, SYMBOL] : [LOWER, UPPER, DIGIT];
  const all = sets.join('');
  for (;;) {
    const chars = Array.from({ length }, () => all[randomInt(0, all.length - 1)] ?? '');
    if (sets.every((set) => chars.some((c) => set.includes(c)))) return chars.join('');
  }
}
