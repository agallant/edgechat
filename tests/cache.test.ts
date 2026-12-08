import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteCachedModel, markComplete } from '../src/llm/cache';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const ID = 'org/model';
const file = (path: string) => ({ url: `https://huggingface.co/${ID}/resolve/main/${path}` });
const weights = file('onnx/model_q4f16.onnx');
const others = ['config.json', 'tokenizer.json', 'tokenizer_config.json'].map(file);
const all = [weights, ...others];

function stubCaches(keys: () => Promise<{ url: string }[]>) {
  const cache = { keys, delete: async () => true };
  vi.stubGlobal('caches', { open: async () => cache });
}

const recorded = () => JSON.parse(localStorage.getItem('edgechat:complete-models') ?? '{}') as Record<string, string[]>;

describe('completion records', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('records a dtype only when its weights, config and tokenizer are cached', async () => {
    stubCaches(async () => []);
    expect(await markComplete(ID, 'q4f16')).toBe(false);
    stubCaches(async () => [weights, ...others.slice(1)]);
    expect(await markComplete(ID, 'q4f16')).toBe(false); // config.json didn't get cached
    stubCaches(async () => all);
    expect(await markComplete(ID, 'q4f16')).toBe(true);
    expect(recorded()[ID]).toEqual(['q4f16']);
  });

  it('drops a check that was running when the model was deleted', async () => {
    const noop = () => undefined;
    let release: (v: { url: string }[]) => void = noop;
    stubCaches(() => (release === noop ? new Promise((r) => (release = r)) : Promise.resolve([])));
    const check = markComplete(ID, 'q4f16');
    await vi.waitFor(() => expect(release).not.toBe(noop)); // the listing has started
    await deleteCachedModel(ID);
    release(all);
    expect(await check).toBe(false);
    expect(recorded()[ID]).toBeUndefined();
  });
});
