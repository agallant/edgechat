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
  | { type: 'interrupt' }
  | { type: 'unload' };

export type WorkerEvent =
  | { type: 'progress'; id: string; loaded: number; total: number; file?: string }
  | { type: 'status'; id: string; message: string }
  | { type: 'loaded'; id: string; modelId: string; backend: Backend; dtype: Dtype; contextLimit: number }
  | { type: 'load-error'; id: string; message: string }
  | { type: 'token'; id: string; text: string }
  | { type: 'done'; id: string; tokens: number; seconds: number; dropped: number; interrupted: boolean }
  | { type: 'generate-error'; id: string; message: string };
