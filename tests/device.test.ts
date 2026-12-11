import { describe, expect, it } from 'vitest';
import { CATALOG, findModel } from '../src/llm/catalog';
import { isMobileUA, isOldSafari, planFor, rateModel, recommendModel, type DeviceCaps } from '../src/llm/device';

const desktopGpu: DeviceCaps = { webgpu: true, shaderF16: true, memoryGB: 8, mobile: false, oldSafari: false };
const desktopCpu: DeviceCaps = { webgpu: false, shaderF16: false, memoryGB: 8, mobile: false, oldSafari: false };
const phoneCpu: DeviceCaps = { webgpu: false, shaderF16: false, mobile: true, oldSafari: false };
const phoneGpu: DeviceCaps = { webgpu: true, shaderF16: true, memoryGB: 6, mobile: true, oldSafari: false };
const gpuNoF16: DeviceCaps = { ...desktopGpu, shaderF16: false };

const model = (id: string) => {
  const m = findModel(id);
  if (!m) throw new Error(id);
  return m;
};

describe('catalog', () => {
  it('has unique ids and a usable variant for every model', () => {
    expect(new Set(CATALOG.map((m) => m.id)).size).toBe(CATALOG.length);
    for (const m of CATALOG) expect(m.webgpu ?? m.wasm).toBeTruthy();
  });

  it('offers something that runs on a phone without WebGPU', () => {
    expect(CATALOG.some((m) => rateModel(m, phoneCpu) === 'good')).toBe(true);
  });
});

describe('planFor', () => {
  it('uses f16 GPU weights when the GPU supports them', () => {
    expect(planFor(model('onnx-community/Qwen3-0.6B-ONNX'), desktopGpu)).toEqual({
      backend: 'webgpu',
      variant: { dtype: 'q4f16', sizeMB: 570 },
    });
  });

  it('avoids f16 weights on GPUs without shader-f16', () => {
    expect(planFor(model('onnx-community/Qwen3-0.6B-ONNX'), gpuNoF16)?.variant.dtype).toBe('q8');
    // Gemma's GPU weights are q4 (fp32 activations), which any WebGPU device can run.
    expect(planFor(model('onnx-community/gemma-3-1b-it-ONNX'), gpuNoF16)?.backend).toBe('webgpu');
  });

  it('falls back to WebAssembly without WebGPU, or when the user prefers the CPU', () => {
    expect(planFor(model('onnx-community/Qwen3-0.6B-ONNX'), desktopCpu)?.backend).toBe('wasm');
    expect(planFor(model('onnx-community/Qwen3-0.6B-ONNX'), desktopGpu, true)?.backend).toBe('wasm');
  });

  it('returns null for GPU-only models on the CPU', () => {
    expect(planFor(model('onnx-community/Llama-3.2-1B-Instruct-q4f16'), desktopCpu)).toBeNull();
    expect(planFor(model('onnx-community/Llama-3.2-1B-Instruct-q4f16'), gpuNoF16)).toBeNull();
  });
});

describe('rateModel', () => {
  it('marks GPU-only models unsupported without WebGPU', () => {
    expect(rateModel(model('onnx-community/Phi-3.5-mini-instruct-onnx-web'), phoneCpu)).toBe('unsupported');
  });

  it('keeps big models off phones', () => {
    expect(rateModel(model('onnx-community/Phi-3.5-mini-instruct-onnx-web'), phoneGpu)).toBe('unsupported');
    expect(rateModel(model('onnx-community/SmolLM2-135M-Instruct-ONNX'), phoneCpu)).toBe('good');
  });

  it('calls large CPU models heavy', () => {
    expect(rateModel(model('onnx-community/gemma-3-1b-it-ONNX'), desktopCpu)).toBe('good');
    expect(rateModel(model('onnx-community/gemma-3-1b-it-ONNX'), phoneCpu)).not.toBe('good');
  });
});

describe('recommendModel', () => {
  it('suggests a small fast model for a phone without WebGPU', () => {
    expect(recommendModel(CATALOG, phoneCpu)?.memoryGB).toBeLessThanOrEqual(0.8);
  });

  it('falls back to the smallest runnable model when nothing fits comfortably', () => {
    const tiny: DeviceCaps = { ...phoneCpu, memoryGB: 2 };
    const pick = recommendModel(CATALOG, tiny);
    expect(pick?.wasm).toBeTruthy();
    expect(pick && rateModel(pick, tiny)).toBe('heavy');
  });

  it('returns null when no model can run', () => {
    expect(recommendModel(CATALOG, { ...phoneCpu, memoryGB: 0.25 })).toBeNull();
  });

  it('respects the CPU preference', () => {
    const llama = model('onnx-community/Llama-3.2-1B-Instruct-q4f16');
    expect(rateModel(llama, desktopGpu)).toBe('good');
    expect(rateModel(llama, desktopGpu, true)).toBe('unsupported');
    expect(recommendModel(CATALOG, desktopGpu, true)?.wasm).toBeTruthy();
  });

  it('suggests something bigger on a desktop GPU', () => {
    const pick = recommendModel(CATALOG, desktopGpu);
    expect(pick?.memoryGB).toBeGreaterThanOrEqual(1.4);
    expect(pick && rateModel(pick, desktopGpu)).toBe('good');
  });

  it('suggests a model with room to spare on an iPad, whatever its memory, and calls Qwen3 0.6B heavy there', () => {
    // iPadOS reports no memory; a Qwen3 0.6B answer with Wikipedia passages peaks near 2.6 GB.
    const ipad: DeviceCaps = { webgpu: true, shaderF16: true, mobile: true, oldSafari: false };
    expect(recommendModel(CATALOG, ipad)?.id).toBe('onnx-community/LFM2-350M-ONNX');
    expect(rateModel(model('onnx-community/Qwen3-0.6B-ONNX'), ipad)).toBe('heavy');
    expect(rateModel(model('onnx-community/Qwen3-1.7B-ONNX'), ipad)).toBe('unsupported');
  });

  it('never suggests a model the device cannot run', () => {
    for (const caps of [desktopGpu, desktopCpu, phoneCpu, phoneGpu, gpuNoF16]) {
      const pick = recommendModel(CATALOG, caps);
      expect(pick && rateModel(pick, caps)).not.toBe('unsupported');
    }
  });
});

describe('user agent checks', () => {
  const iphone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
  const chromeMac =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

  it('detects phones and iPads', () => {
    expect(isMobileUA(iphone, 5)).toBe(true);
    expect(isMobileUA(ipad, 5)).toBe(true);
    expect(isMobileUA(ipad, 0)).toBe(false);
    expect(isMobileUA(chromeMac, 0)).toBe(false);
  });

  it('detects Safari before 26', () => {
    expect(isOldSafari(iphone, 'Apple Computer, Inc.')).toBe(true);
    expect(isOldSafari(ipad, 'Apple Computer, Inc.')).toBe(false);
    expect(isOldSafari(chromeMac, 'Google Inc.')).toBe(false);
  });
});
