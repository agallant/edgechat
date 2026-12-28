import { signal } from '@preact/signals';
import { IdleStop } from '../llm/idle';
import type { WorkerEvent, WorkerRequest } from '../llm/protocol';
import { dataUrlToBlob } from './photo';

/** SmolVLM 256M: small enough for a phone's CPU, and it reads photos, screenshots and text in them. */
export const VISION_MODEL = 'HuggingFaceTB/SmolVLM-256M-Instruct';
export const VISION_MODEL_LABEL = 'SmolVLM 256M';
export const VISION_MODEL_MB = 180;
const MAX_TOKENS = 256;

/** Asked when a photo has no question of its own. */
export const DEFAULT_QUESTION = 'Describe this picture.';

const OK_KEY = 'edgechat:vision-ok';
/** Whether the person has agreed to the one-time model download. */
export const visionAccepted = signal(readAccepted());
function readAccepted(): boolean {
  // Storage can throw when it's blocked; that must not stop the app from starting.
  try {
    return localStorage.getItem(OK_KEY) === '1';
  } catch {
    return false;
  }
}
/**
 * Whether the vision model may be used, asking the first time. Every way in (the picture button,
 * Regenerate on an imported chat) goes through this before anything is downloaded.
 */
export function confirmVision(): boolean {
  if (visionAccepted.value) return true;
  const ok =
    typeof confirm === 'function' &&
    confirm(`Questions about a picture are answered on this device by ${VISION_MODEL_LABEL}, a small vision model of about ${VISION_MODEL_MB} MB, downloaded the first time. Go ahead?`);
  if (ok) acceptVision();
  return ok;
}
export function acceptVision(): void {
  visionAccepted.value = true;
  try {
    localStorage.setItem(OK_KEY, '1');
  } catch {
    // Asked again next time.
  }
}

/** The model download, while the first question waits on it. */
export const visionProgress = signal<{ loaded: number; total: number } | null>(null);

let worker: Worker | null = null;
interface Waiter {
  onToken: (text: string) => void;
  resolve: () => void;
  reject: (e: Error) => void;
}
const waiting = new Map<string, Waiter>();
/** The worker and its model leave memory a minute after the last question, so the chat model keeps its room. */
const idle = new IdleStop(60_000, () => stopWorker());

function stopWorker(message?: string): void {
  worker?.terminate();
  worker = null;
  visionProgress.value = null;
  if (message) for (const w of waiting.values()) w.reject(new Error(message));
  waiting.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  // The model worker's script, in an instance of its own: one bundle to download and cache.
  const w = new Worker(new URL('../llm/llm.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-vision' });
  w.addEventListener('message', (e: MessageEvent<WorkerEvent>) => {
    const ev = e.data;
    if (ev.type === 'look-progress') {
      visionProgress.value = { loaded: ev.loaded, total: ev.total };
      return;
    }
    const p = 'id' in ev ? waiting.get(ev.id) : undefined;
    if (!p) return;
    if (ev.type === 'look-token') {
      visionProgress.value = null;
      p.onToken(ev.text);
    } else if (ev.type === 'looked' || ev.type === 'look-error') {
      waiting.delete(ev.id);
      visionProgress.value = null;
      if (ev.type === 'looked') p.resolve();
      else p.reject(new Error(ev.message));
    }
  });
  w.addEventListener('error', (e) => {
    if (worker === w) {
      stopWorker(e.message || 'The picture model stopped. The device may be out of memory.');
      idle.reset();
    }
  });
  worker = w;
  return w;
}

export class LookStopped extends Error {}

/**
 * Ask the vision model about a photo. Tokens arrive through `onToken` as they're written. Stopping
 * ends the worker (a reply can't be cut short inside it), so the next question starts a fresh one.
 */
export function askAboutPhoto(
  image: string,
  question: string,
  { onToken, signal: stop, plainWasm }: { onToken: (text: string) => void; signal?: AbortSignal; plainWasm: boolean },
): Promise<void> {
  const id = crypto.randomUUID();
  idle.start();
  return new Promise<void>((resolve, reject) => {
    if (stop?.aborted) return reject(new LookStopped('Stopped'));
    // Nothing is downloaded without the person's yes.
    if (!visionAccepted.value) return reject(new Error('The vision model hasn’t been allowed to download.'));
    waiting.set(id, { onToken, resolve, reject });
    stop?.addEventListener(
      'abort',
      () => {
        if (!waiting.has(id)) return;
        waiting.delete(id);
        reject(new LookStopped('Stopped'));
        stopWorker('Stopped');
        idle.reset();
      },
      { once: true },
    );
    getWorker().postMessage({
      type: 'look',
      id,
      model: VISION_MODEL,
      image: dataUrlToBlob(image),
      question: question.trim() || DEFAULT_QUESTION,
      maxTokens: MAX_TOKENS,
      ortBase: new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href,
      plainWasm,
    } satisfies WorkerRequest);
  }).finally(() => idle.finish());
}
