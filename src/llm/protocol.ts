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
}

export type WorkerRequest =
  | {
      type: 'load';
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
  | { type: 'interrupt' }
  | { type: 'unload' };

export type WorkerEvent =
  | { type: 'progress'; loaded: number; total: number; file?: string }
  | { type: 'status'; message: string }
  | { type: 'loaded'; modelId: string; backend: Backend; dtype: Dtype; contextLimit: number }
  | { type: 'load-error'; message: string }
  | { type: 'token'; id: string; text: string }
  | { type: 'done'; id: string; tokens: number; seconds: number; dropped: number; interrupted: boolean }
  | { type: 'generate-error'; id: string; message: string };
