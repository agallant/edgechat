/// <reference lib="webworker" />
/**
 * Runs the language model off the main thread. Model files come from the Hugging Face Hub the
 * first time and from Cache Storage ("transformers-cache") after that, so loading a model you've
 * used before needs no network. Nothing else leaves the device: prompts and replies stay here.
 */
import {
  AutoModelForCausalLM,
  AutoModelForVision2Seq,
  AutoProcessor,
  RawImage,
  type Processor,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
  type DynamicCache,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
  type FeatureExtractionPipeline,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type Tensor,
} from '@huggingface/transformers';
import { fitToBudget } from '../chat/context';
import type { Backend } from './device';
import type { Dtype } from './catalog';
import { Interrupts } from './interrupts';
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

/**
 * The most prompt tokens run through the model in one step. Smaller chunks save little more
 * memory (the rest is the runtime's own working set) and slow the first token down.
 */
const PREFILL_CHUNK = 256;

/**
 * Run all but the last prompt token through the model in chunks, and return the filled cache.
 *
 * The exported models have no `num_logits_to_keep` input, so a forward pass returns logits for
 * every token it's given, and the runtime sizes its buffers for the whole pass. With Qwen3's
 * 152k-token vocabulary, a question with Wikipedia passages (about 600 tokens) took peak memory
 * from 1.2 GB to 3.4 GB in one go, enough for iOS Safari to kill the page. In chunks it peaked
 * at 2.4 GB, and a prompt twice as long at 2.9 GB instead of 4.2 GB.
 *
 * Each chunk goes through `generate` with one new token: it only runs the tokens the cache hasn't
 * seen and stops before the sampled token reaches the cache, so the cache holds exactly the
 * prompt so far. Returns null for short prompts, and when Stop was pressed meanwhile.
 */
async function prefill(m: PreTrainedModel, inputs: { input_ids: Tensor; attention_mask: Tensor }): Promise<DynamicCache | null> {
  const n = inputs.input_ids.dims.at(-1) ?? 0;
  if (n <= PREFILL_CHUNK + 1) return null;
  let cache: DynamicCache | null = null;
  let done = false;
  try {
    for (let end = Math.min(PREFILL_CHUNK, n - 1); ; end = Math.min(end + PREFILL_CHUNK, n - 1)) {
      const out = (await m.generate({
        input_ids: inputs.input_ids.slice(null, [0, end]),
        attention_mask: inputs.attention_mask.slice(null, [0, end]),
        ...(cache ? { past_key_values: cache } : {}),
        max_new_tokens: 1,
        do_sample: false,
        return_dict_in_generate: true,
      })) as unknown as { past_key_values: DynamicCache };
      cache = out.past_key_values;
      if (stopping.interrupted) return null;
      if (end >= n - 1) {
        done = true;
        return cache;
      }
    }
  } finally {
    // Stopped or failed partway: the cache is ours to release. Once returned, the caller owns it.
    if (!done) await cache?.dispose().catch(() => undefined);
  }
}
/** Routes an interrupt to the generation it names, running or still queued. */
const interrupts = new Interrupts(() => stopping.interrupt());

async function generate(req: Extract<WorkerRequest, { type: 'generate' }>): Promise<void> {
  if (!tokenizer || !model) {
    post({ type: 'generate-error', id: req.id, message: 'No model is loaded.' });
    return;
  }
  const tok = tokenizer;
  // Stopped while it waited behind another request: don't start it at all.
  if (!interrupts.start(req.id)) {
    post({ type: 'done', id: req.id, tokens: 0, seconds: 0, dropped: 0, interrupted: true });
    return;
  }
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

  let cache: DynamicCache | null = null;
  try {
    // The chat template can throw (some templates reject unusual turn orders), so it runs in here too.
    const { messages, dropped } = fitToBudget(req.messages, req.options.contextTokens, countTokens);
    // The system prompt and the latest message are always kept: if they alone are too long, say
    // so rather than read a prompt this device may not have the memory for.
    const size = countTokens(messages);
    if (size > req.options.contextTokens) {
      post({ type: 'generate-error', id: req.id, message: tooLong(size, req.options.contextTokens) });
      return;
    }
    const inputs = tok.apply_chat_template(messages, {
      add_generation_prompt: true,
      return_dict: true,
      ...templateVars(),
    });
    const sample = req.options.temperature > 0;
    cache = await prefill(model, inputs as unknown as { input_ids: Tensor; attention_mask: Tensor });
    if (stopping.interrupted) {
      post({ type: 'done', id: req.id, tokens: 0, seconds: 0, dropped, interrupted: true });
      return;
    }
    await model.generate({
      ...inputs,
      // With the prompt already in the cache, only its last token is run here.
      ...(cache ? { past_key_values: cache } : {}),
      max_new_tokens: req.options.maxNewTokens,
      do_sample: sample,
      ...(sample ? { temperature: req.options.temperature, top_p: 0.9 } : {}),
      repetition_penalty: req.options.repetitionPenalty ?? 1.1,
      streamer,
      stopping_criteria: stopping,
    });
    const seconds = started ? (performance.now() - started) / 1000 : 0;
    post({ type: 'done', id: req.id, tokens, seconds, dropped, interrupted: stopping.interrupted });
  } catch (err) {
    post({ type: 'generate-error', id: req.id, message: errorMessage(err) });
  } finally {
    // A cache passed in to `generate` is left alive for reuse; this one isn't reused.
    await cache?.dispose().catch(() => undefined);
    interrupts.finish(req.id);
  }
}

let extractor: { model: string; run: Promise<FeatureExtractionPipeline> } | null = null;

/**
 * Embed texts with a small sentence-transformer on the CPU, so it never competes with the chat
 * model for GPU memory. The model downloads once (about 23 MB) and is cached like the others.
 */
async function embed(req: Extract<WorkerRequest, { type: 'embed' }>): Promise<void> {
  try {
    if (!extractor || extractor.model !== req.model) {
      useLocalRuntime(req.ortBase, req.plainWasm);
      const files = new Map<string, { loaded: number; total: number }>();
      const run = pipeline('feature-extraction', req.model, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (info: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (info.status !== 'progress' || !info.file) return;
          files.set(info.file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded;
            total += f.total;
          }
          post({ type: 'embed-progress', id: req.id, loaded, total });
        },
      });
      extractor = { model: req.model, run };
      // Forget a failed download so the next request tries again.
      run.catch(() => {
        if (extractor?.run === run) extractor = null;
      });
    }
    const fx = await extractor.run;
    const vectors: Float32Array[] = [];
    // Small batches keep memory flat on phones.
    for (let i = 0; i < req.texts.length; i += 16) {
      const out = await fx(req.texts.slice(i, i + 16), { pooling: 'mean', normalize: true });
      const [rows = 0, dims = 0] = out.dims;
      const data = out.data as Float32Array;
      for (let r = 0; r < rows; r++) vectors.push(data.slice(r * dims, (r + 1) * dims));
    }
    post({ type: 'embedded', id: req.id, vectors });
  } catch (err) {
    post({ type: 'embed-error', id: req.id, message: errorMessage(err) });
  }
}

let asr: { model: string; run: Promise<AutomaticSpeechRecognitionPipeline> } | null = null;

/**
 * Speech to text with Whisper on the CPU, in a worker instance of its own, so it never competes
 * with the chat model for GPU memory. The model downloads once (about 41 MB).
 */
async function transcribe(req: Extract<WorkerRequest, { type: 'transcribe' }>): Promise<void> {
  try {
    if (!asr || asr.model !== req.model) {
      useLocalRuntime(req.ortBase, req.plainWasm);
      const files = new Map<string, { loaded: number; total: number }>();
      const run = pipeline('automatic-speech-recognition', req.model, {
        dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
        device: 'wasm',
        progress_callback: (info: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (info.status !== 'progress' || !info.file) return;
          files.set(info.file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded;
            total += f.total;
          }
          post({ type: 'transcribe-progress', id: req.id, loaded, total });
        },
      }) as Promise<AutomaticSpeechRecognitionPipeline>;
      asr = { model: req.model, run };
      // Forget a failed download so the next request tries again.
      run.catch(() => {
        if (asr?.run === run) asr = null;
      });
    }
    const recognise = await asr.run;
    // Whisper reads 30 seconds at a time; longer recordings go in overlapping pieces.
    const long = req.audio.length > 16_000 * 30;
    const out = (await recognise(req.audio, long ? { chunk_length_s: 30, stride_length_s: 5 } : {})) as { text: string } | { text: string }[];
    post({ type: 'transcribed', id: req.id, text: (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text).trim() });
  } catch (err) {
    post({ type: 'transcribe-error', id: req.id, message: errorMessage(err) });
  }
}

let vision: { model: string; run: Promise<{ processor: Processor; model: PreTrainedModel }> } | null = null;

/**
 * Answer a question about a photo with a small vision model (SmolVLM), on the CPU, in a worker
 * instance of its own. Its files (about 180 MB) download once. The page stops an answer by
 * ending the worker.
 */
async function look(req: Extract<WorkerRequest, { type: 'look' }>): Promise<void> {
  try {
    if (!vision || vision.model !== req.model) {
      useLocalRuntime(req.ortBase, req.plainWasm);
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
        post({ type: 'look-progress', id: req.id, loaded, total });
      };
      // The small processor first: if it fails, no model is loaded and left behind in memory.
      const run = AutoProcessor.from_pretrained(req.model, { progress_callback }).then(async (processor) => ({
        processor,
        model: await AutoModelForVision2Seq.from_pretrained(req.model, {
          dtype: { embed_tokens: 'q8', vision_encoder: 'q4', decoder_model_merged: 'q4' },
          device: 'wasm',
          progress_callback,
        }),
      }));
      vision = { model: req.model, run };
      run.catch(() => {
        if (vision?.run === run) vision = null;
      });
    }
    const { processor, model: vlm } = await vision.run;
    const image = await RawImage.fromBlob(req.image);
    const messages = [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: req.question }] }];
    const prompt = processor.apply_chat_template(messages as never, { add_generation_prompt: true }) as string;
    const inputs = await processor(prompt, [image], { do_image_splitting: false });
    const started = performance.now();
    let tokens = 0;
    const streamer = new TextStreamer(processor.tokenizer!, {
      skip_prompt: true,
      skip_special_tokens: true,
      // Text arrives when it decodes, which can take several tokens; tokens are counted as made.
      token_callback_function: (made: bigint[]) => {
        tokens += made.length;
      },
      callback_function: (text: string) => {
        if (text) post({ type: 'look-token', id: req.id, text });
      },
    });
    await vlm.generate({ ...inputs, max_new_tokens: req.maxTokens, do_sample: false, repetition_penalty: 1.1, streamer });
    post({ type: 'looked', id: req.id, tokens, seconds: (performance.now() - started) / 1000 });
  } catch (err) {
    post({ type: 'look-error', id: req.id, message: errorMessage(err) });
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
    interrupts.request(req.ids);
    return;
  }
  queue = queue
    .then(async () => {
      if (req.type === 'load') await load(req);
      else if (req.type === 'generate') await generate(req);
      else if (req.type === 'unload') await dispose();
      else if (req.type === 'embed') await embed(req);
      else if (req.type === 'transcribe') await transcribe(req);
      else if (req.type === 'look') await look(req);
    })
    // One failed request must not stop the ones after it.
    .catch((err: unknown) => {
      if (req.type === 'load') post({ type: 'load-error', id: req.id, message: errorMessage(err) });
      else if (req.type === 'generate') post({ type: 'generate-error', id: req.id, message: errorMessage(err) });
      else if (req.type === 'embed') post({ type: 'embed-error', id: req.id, message: errorMessage(err) });
      else if (req.type === 'transcribe') post({ type: 'transcribe-error', id: req.id, message: errorMessage(err) });
      else if (req.type === 'look') post({ type: 'look-error', id: req.id, message: errorMessage(err) });
    });
});

function tooLong(size: number, limit: number): string {
  return (
    `That message is too long for this model on this device: about ${size.toLocaleString('en-US')} tokens, ` +
    `and it can read ${limit.toLocaleString('en-US')} at a time here. Try a shorter message, or send it in parts.`
  );
}
