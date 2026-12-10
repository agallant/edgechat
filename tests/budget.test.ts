import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  allowances,
  budgetScale,
  contextCap,
  lowerBudget,
  MIN_PROMPT_TOKENS,
  promptTokens,
  reduced,
  reducedModels,
  resetBudget,
  sourceChars,
} from '../src/llm/budget';
import { fitPassages, withContext } from '../src/onebox/prompt';

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.items.set(k, v);
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
});

describe('prompt budget', () => {
  it('asks less of phones and tablets, and of the CPU', () => {
    expect(contextCap({ mobile: false }, 'webgpu')).toBe(4096);
    expect(contextCap({ mobile: true }, 'webgpu')).toBe(2048);
    expect(contextCap({ mobile: false }, 'wasm')).toBe(2048);
    expect(contextCap({ mobile: true }, 'wasm')).toBe(1536);
  });

  it('leaves room for the reply within the smaller of the model and the device', () => {
    expect(promptTokens({ contextLimit: 32768, cap: 2048, maxNewTokens: 512 })).toBe(1536);
    expect(promptTokens({ contextLimit: 1024, cap: 4096, maxNewTokens: 256 })).toBe(768);
    expect(promptTokens({ contextLimit: 32768, cap: 2048, maxNewTokens: 512, scale: 0.5 })).toBe(768);
    // Never so small that a question can't fit.
    expect(promptTokens({ contextLimit: 32768, cap: 1536, maxNewTokens: 2048 })).toBe(MIN_PROMPT_TOKENS);
  });

  it('comes down after each cut-off reply, to a floor, until reset', () => {
    expect(budgetScale('Qwen3 0.6B')).toBe(1);
    expect(lowerBudget('Qwen3 0.6B')).toBe(0.75);
    expect(lowerBudget('Qwen3 0.6B')).toBe(0.56);
    expect(lowerBudget('Qwen3 0.6B')).toBe(0.42);
    expect(lowerBudget('Qwen3 0.6B')).toBe(0.4);
    expect(lowerBudget('Qwen3 0.6B')).toBe(0.4);
    expect(budgetScale('Gemma 3 1B')).toBe(1);
    lowerBudget('Gemma 3 1B');
    expect(Object.keys(reducedModels())).toEqual(['Qwen3 0.6B', 'Gemma 3 1B']);
    resetBudget('Qwen3 0.6B');
    expect(budgetScale('Qwen3 0.6B')).toBe(1);
    resetBudget();
    expect(reducedModels()).toEqual({});
  });

  it('ignores a damaged stored value', () => {
    localStorage.setItem('edgechat:prompt-scale', '{"a": 0.1, "b": "x", "c": 0.6}');
    expect(reducedModels()).toEqual({ c: 0.6 });
    localStorage.setItem('edgechat:prompt-scale', 'not json');
    expect(budgetScale('c')).toBe(1);
  });
});

describe('fitting sources to the prompt', () => {
  const sentence = (n: number) => `Sentence ${n} is here.`;
  const long = Array.from({ length: 40 }, (_, i) => sentence(i)).join(' ');

  it('leaves passages alone when they fit', () => {
    const ps = [{ title: 'A', text: 'short' }];
    expect(fitPassages(ps, 1000)).toEqual(ps);
  });

  it('shares the room out, giving a short passage’s spare room to the long ones', () => {
    const ps = [
      { title: 'Long', text: long },
      { title: 'Short', text: 'Tiny.' },
      { title: 'Long 2', text: long },
    ];
    const out = fitPassages(ps, 400);
    expect(out.map((p) => p.title)).toEqual(['Long', 'Short', 'Long 2']);
    expect(out[1]!.text).toBe('Tiny.');
    const total = out.reduce((n, p) => n + p.text.length, 0);
    expect(total).toBeLessThanOrEqual(400 + 2);
    // Cut at a sentence end, and each long passage keeps a fair share.
    expect(out[0]!.text.endsWith('here.')).toBe(true);
    expect(out[0]!.text.length).toBeGreaterThan(150);
  });

  it('keeps the prompt within budget when passages are added to the question', () => {
    const turns = withContext(
      [{ role: 'user', content: 'who invented the telephone?' }],
      [{ tool: 'wikipedia', query: 'telephone', passages: [{ title: 'Telephone', text: long, url: 'u' }] }],
      sourceChars(256),
    );
    expect(turns[0]!.content.length).toBeLessThan(long.length);
    expect(turns[0]!.content).toContain('Question: who invented the telephone?');
  });

  it('fits the reply and a minimum prompt in the cap together', () => {
    expect(allowances({ contextLimit: 32768, cap: 1536, maxNewTokens: 2048 })).toEqual({ prompt: 384, reply: 1152 });
    expect(allowances({ contextLimit: 32768, cap: 4096, maxNewTokens: 512 })).toEqual({ prompt: 3584, reply: 512 });
    expect(allowances({ contextLimit: 32768, cap: 4096, maxNewTokens: 512, scale: 0.5 })).toEqual({ prompt: 1792, reply: 512 });
    // A model smaller than the minimum prompt: the two still fit in its limit together.
    const tiny = allowances({ contextLimit: 256, cap: 4096, maxNewTokens: 512 });
    expect(tiny).toEqual({ prompt: 255, reply: 1 });
    expect(tiny.prompt + tiny.reply).toBeLessThanOrEqual(256);
  });

  it('reports the scale in effect when it cannot be stored', () => {
    resetBudget();
    const set = vi.spyOn(MemoryStorage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      expect(lowerBudget('Full')).toBe(1);
    } finally {
      set.mockRestore();
    }
    expect(lowerBudget('Full')).toBe(0.75);
    resetBudget();
  });

  it('keeps the list of reduced models current for the screens that show it', () => {
    lowerBudget('A');
    expect(reduced.value).toEqual({ A: 0.75 });
    resetBudget();
    expect(reduced.value).toEqual({});
  });
});
