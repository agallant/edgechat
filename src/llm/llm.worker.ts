/// <reference lib="webworker" />
/**
 * Runs the language model off the main thread. Model files come from the Hugging Face Hub the
 * first time and from Cache Storage ("transformers-cache") after that, so loading a model you've
 * used before needs no network. Nothing else leaves the device: prompts and replies stay here.
 */
import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { fitToBudget } from '../chat/context';
import type { Backend } from './device';
import type { Dtype } from './catalog';
import type { ChatTurn, WorkerEvent, WorkerRequest } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

env.allowLocalModels = false;

let tokenizer: PreTrainedTokenizer | null = null;
let model: PreTrainedModel | null = null;
let thinkingOff = false;
const stopping = new InterruptableStoppingCriteria();

function post(event: WorkerEvent): void {
  self.postMessage(event);
}

function useLocalRuntime(ortBase: string, plain: boolean): void {
  const variant = plain ? '' : '.asyncify';
  const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown } };
  if (onnx.wasm) {
    onnx.wasm.wasmPaths = {
      mjs: `${ortBase}ort-wasm-simd-threaded${variant}.mjs`,
      wasm: `${ortBase}ort-wasm-simd-threaded${variant}.wasm`,
    };
  }
}

async function dispose(): Promise<void> {
  const old = model;
  model = null;
  tokenizer = null;
  await old?.dispose();
}

async function load(req: Extract<WorkerRequest, { type: 'load' }>): Promise<void> {
  await dispose();
  useLocalRuntime(req.ortBase, req.plainWasm);
  thinkingOff = req.disableThinking;

  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (info: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (info.status !== 'progress' || !info.file) return;
    files.set(info.file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    post({ type: 'progress', id: req.id, loaded, total, file: info.file });
  };

  const attempts: { backend: Backend; dtype: Dtype }[] = [{ backend: req.backend, dtype: req.dtype }];
  if (req.fallback) attempts.push(req.fallback);

  let lastError: unknown;
  for (const [i, attempt] of attempts.entries()) {
    try {
      if (i > 0) post({ type: 'status', id: req.id, message: 'GPU unavailable, switching to CPU…' });
      tokenizer = await AutoTokenizer.from_pretrained(req.modelId, { progress_callback });
      model = await AutoModelForCausalLM.from_pretrained(req.modelId, {
        dtype: attempt.dtype,
        device: attempt.backend,
        progress_callback,
      });
      post({ type: 'status', id: req.id, message: 'Warming up…' });
      // One tiny forward pass compiles the GPU shaders now rather than on the first message.
      const warm = tokenizer('Hi');
      await model.generate({ ...warm, max_new_tokens: 1 });
      const config = model.config as { max_position_embeddings?: number };
      post({
        type: 'loaded',
        id: req.id,
        modelId: req.modelId,
        backend: attempt.backend,
        dtype: attempt.dtype,
        contextLimit: config.max_position_embeddings ?? 4096,
      });
      return;
    } catch (err) {
      lastError = err;
      await dispose();
    }
  }
  post({ type: 'load-error', id: req.id, message: errorMessage(lastError) });
}

/**
 * Template variables beyond the typed options (like Qwen3's enable_thinking) are passed through to
 * the chat template at runtime; the type definitions just don't list them.
 */
function templateVars(): Record<string, unknown> {
  return { enable_thinking: !thinkingOff };
}

function countTokens(messages: ChatTurn[]): number {
  if (!tokenizer) return 0;
  const ids = tokenizer.apply_chat_template(messages, {
    add_generation_prompt: true,
    tokenize: true,
    return_tensor: false,
    return_dict: false,
    ...templateVars(),
  });
  return ids.length;
}

async function generate(req: Extract<WorkerRequest, { type: 'generate' }>): Promise<void> {
  if (!tokenizer || !model) {
    post({ type: 'generate-error', id: req.id, message: 'No model is loaded.' });
    return;
  }
  const tok = tokenizer;
  stopping.reset();

  let tokens = 0;
  let started = 0;
  const streamer = new TextStreamer(tok, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (text: string) => {
      if (text) post({ type: 'token', id: req.id, text });
    },
    token_callback_function: () => {
      if (!started) started = performance.now();
      tokens++;
    },
  });

  try {
    // The chat template can throw (some templates reject unusual turn orders), so it runs in here too.
    const { messages, dropped } = fitToBudget(req.messages, req.options.contextTokens, countTokens);
    const inputs = tok.apply_chat_template(messages, {
      add_generation_prompt: true,
      return_dict: true,
      ...templateVars(),
    });
    const sample = req.options.temperature > 0;
    await model.generate({
      ...inputs,
      max_new_tokens: req.options.maxNewTokens,
      do_sample: sample,
      ...(sample ? { temperature: req.options.temperature, top_p: 0.9 } : {}),
      repetition_penalty: 1.1,
      streamer,
      stopping_criteria: stopping,
    });
    const seconds = started ? (performance.now() - started) / 1000 : 0;
    post({ type: 'done', id: req.id, tokens, seconds, dropped, interrupted: stopping.interrupted });
  } catch (err) {
    post({ type: 'generate-error', id: req.id, message: errorMessage(err) });
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : 'Unknown error';
}

// Requests are handled one at a time, except interrupt, which must reach a running generation.
let queue = Promise.resolve();
self.addEventListener('message', (e: MessageEvent<WorkerRequest>) => {
  // Only the page that started this worker can talk to it.
  if (e.origin && e.origin !== self.location.origin) return;
  const req = e.data;
  if (req.type === 'interrupt') {
    stopping.interrupt();
    return;
  }
  queue = queue
    .then(async () => {
      if (req.type === 'load') await load(req);
      else if (req.type === 'generate') await generate(req);
      else if (req.type === 'unload') await dispose();
    })
    // One failed request must not stop the ones after it.
    .catch((err: unknown) => {
      if (req.type === 'load') post({ type: 'load-error', id: req.id, message: errorMessage(err) });
      else if (req.type === 'generate') post({ type: 'generate-error', id: req.id, message: errorMessage(err) });
    });
});
