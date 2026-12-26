/** Messages between the page and the worker that builds word indexes for collections. */
import type { IndexMeta } from './fulltext-store';

export type IndexRequest = { type: 'build'; id: string; file: string } | { type: 'cancel'; id: string };

export type IndexEvent =
  | { type: 'progress'; id: string; phase: 'reading' | 'saving'; done: number; total: number }
  | { type: 'done'; id: string; meta: IndexMeta }
  | { type: 'error'; id: string; message: string; cancelled: boolean };
