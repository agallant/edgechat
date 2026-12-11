/**
 * The curated models EdgeChat offers. Every entry is an ONNX export on the Hugging Face Hub that
 * transformers.js can run, picked for being small enough to download and run in a browser tab.
 *
 * Sizes are the weight files for the dtype we pick on each backend (MB, from the Hub); the
 * tokenizer and config add a few more.
 */

export type Dtype = 'q4f16' | 'q4' | 'q8' | 'fp16';

export interface ModelVariant {
  dtype: Dtype;
  /** Download size in MB. */
  sizeMB: number;
}

export interface CatalogModel {
  /** Hugging Face repo id. */
  id: string;
  name: string;
  family: string;
  /** Parameter count, for display (e.g. "0.6B"). */
  params: string;
  blurb: string;
  tags: string[];
  license: string;
  /** Weights for WebGPU when the GPU supports 16-bit floats. */
  webgpu?: ModelVariant;
  /** Weights for WebGPU without shader-f16. Falls back to `wasm` when absent. */
  webgpuNoF16?: ModelVariant;
  /** Weights for the WebAssembly (CPU) backend. Absent: too big or unsupported on CPU. */
  wasm?: ModelVariant;
  /**
   * Peak memory while answering, in GB, used to judge whether a device can cope: measured with a
   * question plus two Wikipedia passages (about 580 prompt tokens) and a 60-token reply. It's
   * well above the download size for models with large vocabularies (Qwen's 152k tokens, Gemma's
   * 262k), whose output layer works on every token of the vocabulary. The GPU-only models
   * (Llama 3.2 1B, Qwen3 1.7B, Phi-3.5) couldn't be measured that way and are estimates.
   */
  memoryGB: number;
  /** Turn off the chat template's "thinking" mode (Qwen3). */
  disableThinking?: boolean;
}

export const CATALOG: readonly CatalogModel[] = [
  {
    id: 'onnx-community/SmolLM2-135M-Instruct-ONNX',
    name: 'SmolLM2 135M',
    family: 'SmolLM2',
    params: '135M',
    blurb: 'Tiny and instant. Fine for quick rewrites and small talk, not for facts.',
    tags: ['Fastest', 'Any device'],
    license: 'Apache 2.0',
    webgpu: { dtype: 'q4f16', sizeMB: 117 },
    webgpuNoF16: { dtype: 'q8', sizeMB: 136 },
    wasm: { dtype: 'q8', sizeMB: 136 },
    memoryGB: 0.9,
  },
  {
    id: 'onnx-community/LFM2-350M-ONNX',
    name: 'LFM2 350M',
    family: 'LFM2',
    params: '350M',
    blurb: 'Built for phones: quick on CPU, surprisingly capable for its size.',
    tags: ['Fast', 'Phones'],
    license: 'LFM Open License',
    webgpu: { dtype: 'q4f16', sizeMB: 255 },
    webgpuNoF16: { dtype: 'q4', sizeMB: 294 },
    wasm: { dtype: 'q4', sizeMB: 294 },
    memoryGB: 0.8,
  },
  {
    id: 'HuggingFaceTB/SmolLM2-360M-Instruct',
    name: 'SmolLM2 360M',
    family: 'SmolLM2',
    params: '360M',
    blurb: 'Small English model, a step up from 135M while staying light.',
    tags: ['Fast'],
    license: 'Apache 2.0',
    webgpu: { dtype: 'q4f16', sizeMB: 273 },
    webgpuNoF16: { dtype: 'q8', sizeMB: 365 },
    wasm: { dtype: 'q8', sizeMB: 365 },
    memoryGB: 1.4,
  },
  {
    id: 'onnx-community/Qwen2.5-0.5B-Instruct',
    name: 'Qwen2.5 0.5B',
    family: 'Qwen',
    params: '0.5B',
    blurb: 'Well-rounded small assistant. Multilingual, decent at code and summaries.',
    tags: ['Balanced', 'Multilingual'],
    license: 'Apache 2.0',
    webgpu: { dtype: 'q4f16', sizeMB: 483 },
    webgpuNoF16: { dtype: 'q8', sizeMB: 512 },
    wasm: { dtype: 'q8', sizeMB: 512 },
    memoryGB: 2.4,
  },
  {
    id: 'onnx-community/Qwen3-0.6B-ONNX',
    name: 'Qwen3 0.6B',
    family: 'Qwen',
    params: '0.6B',
    blurb: 'Newest small Qwen. Good instruction following for its size.',
    tags: ['Balanced', 'Multilingual'],
    license: 'Apache 2.0',
    webgpu: { dtype: 'q4f16', sizeMB: 570 },
    webgpuNoF16: { dtype: 'q8', sizeMB: 618 },
    wasm: { dtype: 'q8', sizeMB: 618 },
    memoryGB: 2.6,
    disableThinking: true,
  },
  {
    id: 'onnx-community/gemma-3-1b-it-ONNX',
    name: 'Gemma 3 1B',
    family: 'Gemma',
    params: '1B',
    blurb: "Google's compact model. Clear writing and broad general knowledge.",
    tags: ['Quality'],
    license: 'Gemma Terms',
    webgpu: { dtype: 'q4', sizeMB: 859 },
    wasm: { dtype: 'q4', sizeMB: 859 },
    memoryGB: 1.8,
  },
  {
    id: 'onnx-community/Llama-3.2-1B-Instruct-q4f16',
    name: 'Llama 3.2 1B',
    family: 'Llama',
    params: '1B',
    blurb: "Meta's small instruct model. Needs a GPU with 16-bit float support.",
    tags: ['Quality', 'GPU only'],
    license: 'Llama 3.2 License',
    webgpu: { dtype: 'q4f16', sizeMB: 1238 },
    memoryGB: 3,
  },
  {
    id: 'onnx-community/Qwen3-1.7B-ONNX',
    name: 'Qwen3 1.7B',
    family: 'Qwen',
    params: '1.7B',
    blurb: 'Noticeably smarter answers and reasoning. Best on laptops and desktops.',
    tags: ['Smartest', 'GPU only'],
    license: 'Apache 2.0',
    webgpu: { dtype: 'q4f16', sizeMB: 1426 },
    memoryGB: 4,
    disableThinking: true,
  },
  {
    id: 'onnx-community/Phi-3.5-mini-instruct-onnx-web',
    name: 'Phi-3.5 mini',
    family: 'Phi',
    params: '3.8B',
    blurb: "Microsoft's 3.8B model: the strongest here, and the heaviest. Desktop GPUs only.",
    tags: ['Smartest', 'GPU only', 'Large'],
    license: 'MIT',
    webgpu: { dtype: 'q4f16', sizeMB: 2317 },
    memoryGB: 4.5,
  },
];

export function findModel(id: string): CatalogModel | undefined {
  return CATALOG.find((m) => m.id === id);
}

/** "135M" → 0.135, "1.7B" → 1.7; unknown → 0. */
export function paramsB(params: string | undefined): number {
  const m = /^\s*([\d.]+)\s*([MB])\s*$/i.exec(params ?? '');
  if (!m) return 0;
  const n = Number(m[1]);
  return m[2]?.toUpperCase() === 'B' ? n : n / 1000;
}
