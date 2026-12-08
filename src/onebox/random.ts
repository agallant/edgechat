/** Coin flips, dice and random picks, using the platform's cryptographic RNG. */

export type RandomIntent =
  | { kind: 'coin'; count: number }
  | { kind: 'dice'; count: number; sides: number }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'pick'; options: string[] };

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
