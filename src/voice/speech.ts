import { signal } from '@preact/signals';
import { IdleStop } from '../llm/idle';
import type { WorkerEvent, WorkerRequest } from '../llm/protocol';

/** Whisper tiny, multilingual: about 41 MB quantized, quick enough on a phone's CPU. */
export const SPEECH_MODEL = 'onnx-community/whisper-tiny';
export const SPEECH_MODEL_MB = 41;
/** Recordings stop by themselves after this long. */
export const MAX_SECONDS = 120;
const RATE = 16_000;

/** Whether this browser can record from the microphone. */
export function canRecord(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined' && typeof Worker !== 'undefined';
}

const OK_KEY = 'edgechat:voice-ok';
/** Whether the person has agreed to the one-time model download. */
export const voiceAccepted = signal(readAccepted());
function readAccepted(): boolean {
  // Storage can throw when it's blocked; that must not stop the app from starting.
  try {
    return localStorage.getItem(OK_KEY) === '1';
  } catch {
    return false;
  }
}
export function acceptVoice(): void {
  voiceAccepted.value = true;
  try {
    localStorage.setItem(OK_KEY, '1');
  } catch {
    // Asked again next time.
  }
}

/**
 * Whether a recording, and the text it turns into, still belongs to the chat it was started in.
 * `see` is called while rendering, so a switch of chat counts at once, before any effect runs.
 */
export class VoiceTicket {
  private seq = 0;
  private chat: unknown = undefined;
  /** The created chat already taken over from the draft: that exception is used once. */
  private adopted: unknown = undefined;
  /** How many times the chat on screen has changed to another one. */
  switches = 0;
  /**
   * The chat on screen now. `born` is a chat just created by sending from the empty draft: the
   * draft becoming it is the same chat, not a switch. Only the first time: coming back to that
   * chat later, from a new draft, is a switch like any other.
   */
  see(chat: unknown, born?: unknown): void {
    if (chat === this.chat) return;
    const same = this.chat === null && chat != null && chat === born && born !== this.adopted;
    this.chat = chat;
    if (same) {
      this.adopted = born;
      return;
    }
    this.seq++;
    this.switches++;
  }
  /** Everything taken so far stops counting (cancel, unmount). */
  drop(): void {
    this.seq++;
  }
  /** A check that stays true until the chat changes or `drop` is called. */
  take(): () => boolean {
    const seq = this.seq;
    return () => seq === this.seq;
  }
}

/**
 * Stop a recording and turn it into text. Null when it stopped mattering meanwhile (the chat
 * changed, or it was cancelled), however late in the work that happened.
 */
export async function hear(rec: Recording, live: () => boolean, toText: (audio: Float32Array) => Promise<string>): Promise<string | null> {
  const text = cleanTranscript(await toText(await rec.stop()));
  return live() ? text : null;
}

export interface Recording {
  /** Stop and hand back the audio, mono at 16 kHz. */
  stop(): Promise<Float32Array>;
  /** Stop and throw the audio away. */
  cancel(): void;
}

/**
 * Start recording from the microphone. Rejects if the person says no or there's none. If the
 * recorder fails later, the microphone is released and `onError` says why.
 */
export async function record(onAutoStop: () => void, onError: (err: unknown) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream);
  } catch (err) {
    release();
    throw err;
  }
  const chunks: Blob[] = [];
  recorder.addEventListener('dataavailable', (e) => e.data.size && chunks.push(e.data));
  const ended = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }));
  try {
    recorder.start();
  } catch (err) {
    release();
    throw err;
  }
  const limit = setTimeout(onAutoStop, MAX_SECONDS * 1000);
  /** A failure the recorder reported; `stop()` throws it rather than hand back partial audio. */
  let failure: unknown = null;
  // Error events come later, never during start(), so listening from here misses none.
  recorder.addEventListener('error', (e) => {
    failure = (e as Event & { error?: unknown }).error ?? new Error('the microphone failed');
    clearTimeout(limit);
    release();
    onError(failure);
  });
  const finish = async () => {
    clearTimeout(limit);
    if (recorder.state !== 'inactive') recorder.stop();
    await ended;
    release();
  };
  return {
    async stop() {
      await finish();
      if (failure) throw failure instanceof Error ? failure : new Error('the microphone failed');
      return toMono16k(new Blob(chunks, { type: recorder.mimeType }));
    },
    cancel() {
      void finish();
    },
  };
}

/** Decode recorded audio and resample it to what Whisper reads: one channel, 16 kHz. */
async function toMono16k(blob: Blob): Promise<Float32Array> {
  const bytes = await blob.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(bytes);
    const length = Math.max(1, Math.ceil(decoded.duration * RATE));
    const offline = new OfflineAudioContext(1, length, RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    return (await offline.startRendering()).getChannelData(0);
  } finally {
    void ctx.close();
  }
}

/** The model download, while the first transcription waits on it. */
export const speechProgress = signal<{ loaded: number; total: number } | null>(null);

let worker: Worker | null = null;
const waiting = new Map<string, { resolve: (t: string) => void; reject: (e: Error) => void }>();
/** The worker and its model leave memory a minute after the last transcription. */
const idle = new IdleStop(60_000, () => {
  worker?.terminate();
  worker = null;
});

function getWorker(): Worker {
  if (worker) return worker;
  // The model worker's script, in an instance of its own: one bundle to download and cache.
  const w = new Worker(new URL('../llm/llm.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-speech' });
  w.addEventListener('message', (e: MessageEvent<WorkerEvent>) => {
    const ev = e.data;
    if (ev.type === 'transcribe-progress') {
      speechProgress.value = { loaded: ev.loaded, total: ev.total };
      return;
    }
    if (ev.type !== 'transcribed' && ev.type !== 'transcribe-error') return;
    const p = waiting.get(ev.id);
    waiting.delete(ev.id);
    speechProgress.value = null;
    if (ev.type === 'transcribed') p?.resolve(ev.text);
    else if (ev.type === 'transcribe-error') p?.reject(new Error(ev.message));
  });
  w.addEventListener('error', (e) => {
    const message = e.message || 'Speech recognition stopped. The device may be out of memory.';
    for (const p of waiting.values()) p.reject(new Error(message));
    waiting.clear();
    speechProgress.value = null;
    w.terminate();
    if (worker === w) {
      worker = null;
      idle.reset();
    }
  });
  worker = w;
  return w;
}

/** Whisper's text for the audio, or "" for silence. */
export function transcribe(audio: Float32Array, plainWasm: boolean): Promise<string> {
  const id = crypto.randomUUID();
  idle.start();
  return new Promise<string>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    // A worker that can't start, or a message that can't be sent, leaves nothing waiting.
    try {
      getWorker().postMessage(
        {
          type: 'transcribe',
          id,
          model: SPEECH_MODEL,
          audio,
          ortBase: new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href,
          plainWasm,
        } satisfies WorkerRequest,
        [audio.buffer],
      );
    } catch (err) {
      waiting.delete(id);
      reject(err);
    }
  }).finally(() => idle.finish());
}

/** Whisper's markers for no speech ("[BLANK_AUDIO]", "(music)") aren't words to send. */
export function cleanTranscript(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\((?:music|applause|silence|laughs?|inaudible|blank_audio)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
