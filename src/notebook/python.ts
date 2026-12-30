import { signal } from '@preact/signals';
import { packageBaseUrl } from './packages';
import type { CellResult, PyEvent, PyRequest } from './protocol';

/** About how much Python downloads the first time a notebook runs. */
export const PYTHON_MB = 13;

export type PythonState = { kind: 'off' } | { kind: 'loading' } | { kind: 'ready'; version: string } | { kind: 'error'; message: string };
export const python = signal<PythonState>({ kind: 'off' });
/** Packages being downloaded for the cell about to run, if any. */
export const pythonPackages = signal<string[]>([]);

export class PythonStopped extends Error {}
/** Python itself went (out of memory, most likely): the names cells defined are gone with it. */
export class PythonLost extends Error {}

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
/** Settles the start in progress when Python stops before it's ready. */
let failStart: ((e: Error) => void) | null = null;
const waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

/** Start Python, if it isn't running: loads Pyodide from the app's own files (cached after the first time). */
export function startPython(): Promise<void> {
  if (ready) return ready;
  python.value = { kind: 'loading' };
  const w = new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module', name: 'edgechat-python' });
  worker = w;
  ready = new Promise<void>((resolve, reject) => {
    failStart = reject;
    w.addEventListener('message', (e: MessageEvent<PyEvent>) => {
      const ev = e.data;
      if (ev.type === 'packages') {
        pythonPackages.value = ev.names;
      } else if (ev.type === 'ready') {
        python.value = { kind: 'ready', version: ev.version };
        failStart = null;
        resolve();
      } else if (ev.type === 'init-error') {
        python.value = { kind: 'error', message: ev.message };
        reject(new Error(ev.message));
        stopPython();
      } else {
        const p = waiting.get(ev.id);
        waiting.delete(ev.id);
        if (ev.type === 'failed') p?.reject(new Error(ev.message));
        else p?.resolve(ev.type === 'ran' ? ev.result : ev.type === 'imported' ? ev.modules : ev.cells);
      }
    });
    w.addEventListener('error', (e) => {
      const message = e.message || 'Python stopped. The device may be out of memory.';
      python.value = { kind: 'error', message };
      reject(new Error(message));
      stopPython(message);
    });
  });
  ready.catch(() => undefined);
  w.postMessage({
    type: 'init',
    indexURL: new URL(`${import.meta.env.BASE_URL}pyodide/`, location.href).href,
    packageBaseUrl: packageBaseUrl(__PYODIDE_VERSION__),
  } satisfies PyRequest);
  return ready;
}

/** End Python: what's running stops, and every name it held is gone. */
export function stopPython(message?: string): void {
  worker?.terminate();
  worker = null;
  const error = () => (message ? new PythonLost(message) : new PythonStopped('Stopped'));
  // Whatever waits for Python to start learns it won't, and the next start is a new one.
  failStart?.(error());
  failStart = null;
  ready = null;
  pythonPackages.value = [];
  for (const p of waiting.values()) p.reject(error());
  waiting.clear();
  if (!message && python.value.kind !== 'error') python.value = { kind: 'off' };
}

/** A request without its id, for each kind of request (Omit alone would merge the union). */
type Unsent<R> = R extends { id: string } ? Omit<R, 'id'> : never;

function ask<T>(req: Unsent<PyRequest>): Promise<T> {
  return startPython().then(
    () =>
      new Promise<T>((resolve, reject) => {
        const id = crypto.randomUUID();
        waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
        worker!.postMessage({ ...req, id } as PyRequest);
      }),
  );
}

export interface Analysis {
  id: string;
  defs: string[];
  refs: string[];
  /** The names read that Python doesn't provide (not builtins), so only another cell can. */
  missing?: string[];
  /** A syntax error, which keeps the cell from running. */
  error?: string;
}

export function analyzeCells(cells: { id: string; code: string }[]): Promise<Analysis[]> {
  return ask<Analysis[]>({ type: 'analyze', cells });
}

/** The modules the cells import that aren't part of Python (numpy, not math), for an export's dependencies. */
export function importedModules(cells: string[]): Promise<string[]> {
  return ask<string[]>({ type: 'imports', cells });
}

export function runCell(code: string, refs: string[], defs: string[]): Promise<CellResult> {
  return ask<CellResult>({ type: 'run', code, refs, defs });
}

/** The cells of a marimo `.py` app, read with Python's own parser. */
export function parseMarimo(source: string): Promise<string[]> {
  return ask<string[]>({ type: 'parse-marimo', source });
}

/** Drop names a deleted cell defined. */
export function forgetNames(defs: string[]): void {
  if (worker && defs.length) worker.postMessage({ type: 'forget', defs } satisfies PyRequest);
}
