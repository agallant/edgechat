import { signal } from '@preact/signals';
import type { Backend, DeviceCaps } from './device';

/**
 * How much text EdgeChat gives a model at once. A longer prompt needs more memory while it's read
 * (activations) and for as long as the reply is written (the attention cache), and a browser tab
 * that asks for too much is closed without warning: iOS Safari does this well before the device
 * runs out of RAM, and its limit isn't published or measurable from the page. So the prompt is
 * capped by device as well as by the model, and the cap for a model comes down each time a reply
 * from it is cut off by the page dying.
 */

/** Prompt plus reply, in tokens, by kind of device and backend. */
export function contextCap(caps: Pick<DeviceCaps, 'mobile'> | null, backend: Backend): number {
  const mobile = caps?.mobile ?? false;
  if (backend === 'webgpu') return mobile ? 2048 : 4096;
  // On the CPU every prompt token also costs time: keep the wait for the first word short.
  return mobile ? 1536 : 2048;
}

/** Never ask for less than this: the system prompt and a question must still fit. */
export const MIN_PROMPT_TOKENS = 384;

/** Each cut-off reply takes this much off a model's prompt size, down to `MIN_SCALE`. */
export const CUT_FACTOR = 0.75;
export const MIN_SCALE = 0.4;

/**
 * Tokens the prompt and the reply may use, together within the model's limit and the device cap.
 * The reply gives way first, so a prompt of `MIN_PROMPT_TOKENS` always fits: with a reply
 * setting of 2048 and a cap of 1536, the reply gets 1152.
 */
export function allowances(opts: { contextLimit: number; cap: number; maxNewTokens: number; scale?: number }): {
  prompt: number;
  reply: number;
} {
  const total = Math.max(2, Math.min(opts.contextLimit, opts.cap));
  const reply = Math.max(1, Math.min(opts.maxNewTokens, total - MIN_PROMPT_TOKENS));
  // A model whose whole context is smaller than the usual minimum gets what's left of it.
  const floor = Math.min(MIN_PROMPT_TOKENS, total - reply);
  const prompt = Math.max(floor, Math.floor((total - reply) * (opts.scale ?? 1)));
  return { prompt, reply };
}

/** Tokens the prompt may use. */
export function promptTokens(opts: { contextLimit: number; cap: number; maxNewTokens: number; scale?: number }): number {
  return allowances(opts).prompt;
}

/**
 * Characters of retrieved passages that fit in a prompt of `tokens`: about half of it, leaving
 * the rest for the system prompt, earlier turns and the question. English runs about four
 * characters a token; three keeps a margin for other languages and for numbers.
 */
export function sourceChars(tokens: number): number {
  return Math.floor(tokens * 0.5 * 3);
}

const KEY = 'edgechat:prompt-scale';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The models whose prompts were cut down on this device, with how far (1 = full size). */
export function reducedModels(): Record<string, number> {
  return read();
}

/** The same, kept current for the screens that show it (recovery can change it at any time). */
export const reduced = signal<Record<string, number>>(read());

function read(): Record<string, number> {
  try {
    const v = JSON.parse(storage()?.getItem(KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, number> = {};
    for (const [model, scale] of Object.entries(v)) {
      if (typeof scale === 'number' && scale >= MIN_SCALE && scale < 1) out[model] = scale;
    }
    return out;
  } catch {
    return {};
  }
}

function write(scales: Record<string, number>): void {
  try {
    const s = storage();
    if (!s) return;
    if (Object.keys(scales).length) s.setItem(KEY, JSON.stringify(scales));
    else s.removeItem(KEY);
  } catch {
    // Full or blocked: the prompt just stays at its size.
  }
  reduced.value = read();
}

export function budgetScale(model: string): number {
  return reducedModels()[model] ?? 1;
}

/**
 * A reply from `model` was cut off: give it less from now on. Returns the scale now in effect,
 * which stays the old one if it couldn't be stored.
 */
export function lowerBudget(model: string): number {
  const scales = reducedModels();
  const next = Math.max(MIN_SCALE, Math.round((scales[model] ?? 1) * CUT_FACTOR * 100) / 100);
  write({ ...scales, [model]: next });
  return budgetScale(model);
}

/** Back to full size, for one model or all of them. */
export function resetBudget(model?: string): void {
  if (model === undefined) return write({});
  const scales = reducedModels();
  delete scales[model];
  write(scales);
}
