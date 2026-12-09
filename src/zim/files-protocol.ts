/** Messages between the page and the worker that writes collections to the device. */

/** The folder in the Origin Private File System that holds collections. */
export const KNOWLEDGE_DIR = 'knowledge';

/** Written in pieces of this size. */
export const CHUNK_BYTES = 8 * 1024 * 1024;

export type FilesRequest =
  | { type: 'copy'; id: string; name: string; file: Blob }
  /** Download `url` into `name`, carrying on from what's already there. */
  | { type: 'download'; id: string; name: string; url: string; size: number }
  /** Stop a copy or download and delete what was written. */
  | { type: 'cancel'; id: string }
  /** Stop a download and keep what was written, to resume later. */
  | { type: 'pause'; id: string };

export type FilesEvent =
  | { type: 'progress'; id: string; done: number; total: number }
  | { type: 'done'; id: string }
  | { type: 'error'; id: string; message: string; cancelled: boolean; paused?: boolean };
