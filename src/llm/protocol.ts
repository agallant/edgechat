import type { Backend } from './device';
import type { Dtype } from './catalog';

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerationOptions {
  maxNewTokens: number;
  temperature: number;
  /** Tokens the prompt may use; older turns are dropped to fit. */
  contextTokens: number;
  /**
   * Discourages repeating tokens (1 = off). It counts the prompt too, so answers that should copy
   * facts from supplied sources turn it off.
   */
  repetitionPenalty?: number;
}

export type WorkerRequest =
  | {
      type: 'load';
      /** Tags this load's events, so the page can ignore a load it has since replaced. */
      id: string;
      modelId: string;
      backend: Backend;
      dtype: Dtype;
      /** Fallback to try if the first backend fails to start (e.g. a GPU driver problem). */
      fallback?: { backend: Backend; dtype: Dtype };
      ortBase: string;
      plainWasm: boolean;
      disableThinking: boolean;
    }
  | { type: 'generate'; id: string; messages: ChatTurn[]; options: GenerationOptions }
  /** Stop the running generation, and skip `ids` if they haven't started yet. */
  | { type: 'interrupt'; ids: string[] }
  | { type: 'unload' }
  | {
      /** Sentence embeddings for notes search, from a small model that runs beside the chat model. */
      type: 'embed';
      id: string;
      model: string;
      texts: string[];
      ortBase: string;
      plainWasm: boolean;
    }
  | {
      /** Speech to text with Whisper, in a worker instance of its own (see `src/voice/speech.ts`). */
      type: 'transcribe';
      id: string;
      model: string;
      /** Mono audio at 16 kHz. */
      audio: Float32Array;
      ortBase: string;
      plainWasm: boolean;
    }
  | {
      /** A question about a photo, for a small vision model in a worker instance of its own (see `src/vision/vision.ts`). */
      type: 'look';
      id: string;
      model: string;
      image: Blob;
      question: string;
      maxTokens: number;
      ortBase: string;
      plainWasm: boolean;
    };

export type WorkerEvent =
  | { type: 'progress'; id: string; loaded: number; total: number; file?: string }
  | { type: 'status'; id: string; message: string }
  | { type: 'loaded'; id: string; modelId: string; backend: Backend; dtype: Dtype; contextLimit: number }
  | { type: 'load-error'; id: string; message: string }
  | { type: 'token'; id: string; text: string }
  | { type: 'done'; id: string; tokens: number; seconds: number; dropped: number; interrupted: boolean }
  | { type: 'generate-error'; id: string; message: string }
  | { type: 'embed-progress'; id: string; loaded: number; total: number }
  | { type: 'embedded'; id: string; vectors: Float32Array[] }
  | { type: 'embed-error'; id: string; message: string }
  | { type: 'transcribe-progress'; id: string; loaded: number; total: number }
  | { type: 'transcribed'; id: string; text: string }
  | { type: 'transcribe-error'; id: string; message: string }
  | { type: 'look-progress'; id: string; loaded: number; total: number }
  | { type: 'look-token'; id: string; text: string }
  | { type: 'looked'; id: string; tokens: number; seconds: number }
  | { type: 'look-error'; id: string; message: string };
