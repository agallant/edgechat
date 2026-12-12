/** Messages between the page and the worker that writes collections to the device. */

/** The folder in the Origin Private File System that holds collections. */
export const KNOWLEDGE_DIR = 'knowledge';

/** Written in pieces of this size. */
export const CHUNK_BYTES = 8 * 1024 * 1024;

export type FilesRequest = { type: 'copy'; id: string; name: string; file: Blob } | { type: 'cancel'; id: string };

export type FilesEvent =
  | { type: 'progress'; id: string; done: number; total: number }
  | { type: 'done'; id: string }
  | { type: 'error'; id: string; message: string; cancelled: boolean };
