import { computed, signal } from '@preact/signals';
import { gpuFailed, markComplete, markGpuFailed } from './cache';
import { CATALOG, findModel, type CatalogModel, type Dtype } from './catalog';
import { IdleStop } from './idle';
import { detectCaps, planFor, type Backend, type DeviceCaps, type ModelPlan } from './device';
import type { ChatTurn, GenerationOptions, WorkerEvent, WorkerRequest } from './protocol';

export type EngineState =
  | { kind: 'idle' }
  | { kind: 'loading'; modelId: string; loaded: number; total: number; message: string }
  | { kind: 'ready'; modelId: string; backend: Backend; dtype: Dtype; contextLimit: number }
  | { kind: 'error'; modelId: string; message: string };

export const caps = signal<DeviceCaps | null>(null);
export const engine = signal<EngineState>({ kind: 'idle' });
export const generating = signal(false);

export const loadedModel = computed<CatalogModel | undefined>(() => {
  const s = engine.value;
  return s.kind === 'ready' ? findModel(s.modelId) : undefined;
});

export interface GenerationResult {
  text: string;
  tokens: number;
  seconds: number;
  dropped: number;
  interrupted: boolean;
}

interface Pending {
  text: string;
  onToken: (text: string) => void;
  resolve: (r: GenerationResult) => void;
  reject: (e: Error) => void;
}

interface PendingEmbed {
  onProgress?: (loaded: number, total: number) => void;
  resolve: (v: Float32Array[]) => void;
  reject: (e: Error) => void;
}

let worker: Worker | null = null;
const embeds = new Map<string, PendingEmbed>();
const pending = new Map<string, Pending>();
let loadWaiters: { id: string; backend: Backend; resolve: () => void; reject: (e: Error) => void } | null = null;

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./llm.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-llm' });
  worker.addEventListener('message', (e: MessageEvent<WorkerEvent>) => handle(e.data));
  worker.addEventListener('error', (e) => {
    const message = e.message || 'The model worker crashed. The device may be out of memory.';
    failAll(message);
  });
  return worker;
}

/**
 * Notes are embedded in a worker of their own, so indexing a long note (or downloading the
 * embedding model) never makes a chat wait. It runs on the CPU, beside the chat model.
 */
let embedWorker: Worker | null = null;

/** How long the notes worker stays up after its last search or indexing job. */
export const EMBED_IDLE_MS = 60_000;

const embedIdle = new IdleStop(EMBED_IDLE_MS, () => {
  embedWorker?.terminate();
  embedWorker = null;
});

function getEmbedWorker(): Worker {
  if (embedWorker) return embedWorker;
  const w = new Worker(new URL('./llm.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-embed' });
  w.addEventListener('message', (e: MessageEvent<WorkerEvent>) => handle(e.data));
  w.addEventListener('error', (e) => {
    const message = e.message || 'The search model stopped. The device may be out of memory.';
    for (const p of embeds.values()) p.reject(new Error(message));
    embeds.clear();
    w.terminate();
    if (embedWorker === w) {
      embedWorker = null;
      embedIdle.reset();
    }
  });
  embedWorker = w;
  return w;
}

function failAll(message: string): void {
  const s = engine.value;
  if (s.kind === 'loading' || s.kind === 'ready') engine.value = { kind: 'error', modelId: s.modelId, message };
  loadWaiters?.reject(new Error(message));
  loadWaiters = null;
  for (const p of pending.values()) p.reject(new Error(message));
  pending.clear();
  generating.value = false;
  worker?.terminate();
  worker = null;
}

function handle(ev: WorkerEvent): void {
  const s = engine.value;
  // Any successful load means those files are on the device now, even one a newer load replaced.
  const marked = ev.type === 'loaded' ? markComplete(ev.modelId, ev.dtype).catch(() => false) : null;
  // Events from a load that a newer one replaced are stale: the worker is already moving on.
  if (
    (ev.type === 'progress' || ev.type === 'status' || ev.type === 'loaded' || ev.type === 'load-error') &&
    ev.id !== loadWaiters?.id
  ) {
    return;
  }
  switch (ev.type) {
    case 'progress':
      if (s.kind === 'loading') engine.value = { ...s, loaded: ev.loaded, total: ev.total, message: 'Downloading…' };
      break;
    case 'status':
      if (s.kind === 'loading') engine.value = { ...s, message: ev.message };
      break;
    case 'loaded':
      engine.value = {
        kind: 'ready',
        modelId: ev.modelId,
        backend: ev.backend,
        dtype: ev.dtype,
        contextLimit: ev.contextLimit,
      };
      if (loadWaiters?.backend === 'webgpu' && ev.backend === 'wasm') markGpuFailed(ev.modelId);
      {
        // Resolve once the completion record is written, so a library refresh right after sees it.
        const waiter = loadWaiters;
        loadWaiters = null;
        void marked?.then(() => waiter?.resolve());
      }
      break;
    case 'load-error':
      engine.value = { kind: 'error', modelId: s.kind === 'loading' ? s.modelId : '', message: ev.message };
      loadWaiters?.reject(new Error(ev.message));
      loadWaiters = null;
      break;
    case 'token': {
      const p = pending.get(ev.id);
      if (p) {
        p.text += ev.text;
        p.onToken(p.text);
      }
      break;
    }
    case 'done': {
      const p = pending.get(ev.id);
      pending.delete(ev.id);
      generating.value = pending.size > 0;
      p?.resolve({ text: p.text, tokens: ev.tokens, seconds: ev.seconds, dropped: ev.dropped, interrupted: ev.interrupted });
      break;
    }
    case 'embed-progress':
      embeds.get(ev.id)?.onProgress?.(ev.loaded, ev.total);
      break;
    case 'embedded':
      embeds.get(ev.id)?.resolve(ev.vectors);
      embeds.delete(ev.id);
      break;
    case 'embed-error':
      embeds.get(ev.id)?.reject(new Error(ev.message));
      embeds.delete(ev.id);
      break;
    case 'generate-error': {
      const p = pending.get(ev.id);
      pending.delete(ev.id);
      generating.value = pending.size > 0;
      p?.reject(new Error(ev.message));
      break;
    }
  }
}

function send(req: WorkerRequest): void {
  getWorker().postMessage(req);
}

export async function initCaps(): Promise<DeviceCaps> {
  const c = await detectCaps();
  caps.value = c;
  return c;
}

/**
 * The plan for a model here: as `planFor`, except that a model whose GPU start failed on this
 * device before (and then ran on the CPU) goes straight to the CPU.
 */
export function planForDevice(model: CatalogModel, c: DeviceCaps, preferCpu: boolean): ModelPlan | null {
  if (model.wasm && gpuFailed(model.id)) return { backend: 'wasm', variant: model.wasm };
  return planFor(model, c, preferCpu);
}

let selections = 0;

/** How many times a model has been asked for, counting requests still waiting on device checks. */
export function modelRequests(): number {
  return selections;
}

/** Download (if needed) and start a model. Resolves once it's ready to chat. */
export async function loadModel(modelId: string, preferCpu = false): Promise<void> {
  selections++;
  const model = findModel(modelId);
  const c = caps.value ?? (await initCaps());
  if (!model) throw new Error(`Unknown model ${modelId}`);
  const plan = planForDevice(model, c, preferCpu);
  if (!plan) {
    const message = preferCpu
      ? `${model.name} needs the GPU. Turn off "Run models on the CPU" in Settings to use it.`
      : `${model.name} can't run on this device.`;
    engine.value = { kind: 'error', modelId, message };
    throw new Error(message);
  }
  const cpu = plan.backend === 'webgpu' && model.wasm ? { backend: 'wasm' as const, dtype: model.wasm.dtype } : undefined;

  loadWaiters?.reject(new Error('Cancelled'));
  const id = crypto.randomUUID();
  engine.value = { kind: 'loading', modelId, loaded: 0, total: 0, message: 'Starting…' };
  const done = new Promise<void>((resolve, reject) => (loadWaiters = { id, backend: plan.backend, resolve, reject }));
  send({
    type: 'load',
    id,
    modelId,
    backend: plan.backend,
    dtype: plan.variant.dtype,
    fallback: cpu,
    ortBase: new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href,
    plainWasm: c.oldSafari && !c.webgpu,
    disableThinking: !!model.disableThinking,
  });
  return done;
}

export function unloadModel(): void {
  loadWaiters?.reject(new Error('Cancelled'));
  loadWaiters = null;
  if (worker) send({ type: 'unload' });
  engine.value = { kind: 'idle' };
}

export function generate(
  messages: ChatTurn[],
  options: GenerationOptions,
  onToken: (text: string) => void,
  /** Stops this generation alone (where `interrupt` stops every one). */
  signal?: AbortSignal,
): Promise<GenerationResult> {
  const id = crypto.randomUUID();
  generating.value = true;
  return new Promise<GenerationResult>((resolve, reject) => {
    pending.set(id, { text: '', onToken, resolve, reject });
    send({ type: 'generate', id, messages, options });
    signal?.addEventListener('abort', () => pending.has(id) && send({ type: 'interrupt', ids: [id] }), { once: true });
  });
}

/** Sentence embeddings (unit length) for each text. Downloads the embedding model on first use. */
export function embed(
  model: string,
  texts: string[],
  onProgress?: (loaded: number, total: number) => void,
): Promise<Float32Array[]> {
  if (!texts.length) return Promise.resolve([]);
  const id = crypto.randomUUID();
  embedIdle.start();
  const settle = () => embedIdle.finish();
  return new Promise<Float32Array[]>((resolve, reject) => {
    embeds.set(id, {
      onProgress,
      resolve: (v) => (settle(), resolve(v)),
      reject: (e) => (settle(), reject(e)),
    });
    getEmbedWorker().postMessage({
      type: 'embed',
      id,
      model,
      texts,
      ortBase: new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href,
      plainWasm: !!caps.value?.oldSafari,
    } satisfies WorkerRequest);
  });
}

export function interrupt(): void {
  // Names the queued generations too, so one waiting behind another never starts after Stop.
  if (worker) send({ type: 'interrupt', ids: [...pending.keys()] });
}

export { CATALOG };
