/// <reference lib="webworker" />
/**
 * Python for notebooks: Pyodide, loaded from the app's own `pyodide/` folder, running EdgeChat's
 * notebook runtime (runtime.py). Requests are handled one at a time. A run can't be interrupted
 * in place (that needs SharedArrayBuffer, which GitHub Pages can't enable), so Stop ends this worker.
 */
import type { PyodideAPI } from 'pyodide';
import type { PyEvent, PyRequest } from './protocol';
import runtimeSource from './runtime.py?raw';

declare const self: DedicatedWorkerGlobalScope;

const post = (e: PyEvent) => self.postMessage(e);
let py: PyodideAPI | null = null;
let call: ((name: string, ...args: string[]) => string) | null = null;

async function init(indexURL: string): Promise<void> {
  try {
    const { loadPyodide } = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as typeof import('pyodide');
    py = await loadPyodide({ indexURL, stdout: () => undefined, stderr: () => undefined });
    py.runPython(runtimeSource);
    const globals = py.globals;
    call = (name, ...args) => {
      const fn = globals.get(name) as (...a: string[]) => string;
      return fn(...args);
    };
    post({ type: 'ready', version: String(py.runPython('import sys; sys.version.split()[0]')) });
  } catch (err) {
    post({ type: 'init-error', message: err instanceof Error ? err.message : String(err) });
  }
}

function handle(req: PyRequest): void {
  if (req.type === 'forget') {
    call?.('forget', JSON.stringify(req.defs));
    return;
  }
  if (req.type === 'init') return;
  try {
    if (!call) throw new Error('Python isn’t ready.');
    if (req.type === 'analyze') {
      const cells = req.cells.map((c) => ({ id: c.id, ...(JSON.parse(call!('analyze', c.code)) as { defs?: string[]; refs?: string[]; error?: string }) }));
      post({ type: 'analyzed', id: req.id, cells: cells.map((c) => ({ id: c.id, defs: c.defs ?? [], refs: c.refs ?? [], error: c.error })) });
    } else if (req.type === 'parse-marimo') {
      const out = JSON.parse(call('parse_marimo', req.source)) as { cells?: string[]; error?: string };
      if (out.error) throw new Error(out.error);
      post({ type: 'parsed', id: req.id, cells: out.cells ?? [] });
    } else {
      const result = JSON.parse(call('run_cell', req.code, JSON.stringify(req.refs), JSON.stringify(req.defs)));
      post({ type: 'ran', id: req.id, result });
    }
  } catch (err) {
    post({ type: 'failed', id: req.id, message: err instanceof Error ? err.message : String(err) });
  }
}

let started: Promise<void> | null = null;
self.addEventListener('message', (e: MessageEvent<PyRequest>) => {
  // Only the page that started this worker can post to it; this keeps to the other workers' rule.
  if (e.origin && e.origin !== self.location.origin) return;
  const req = e.data;
  if (req.type === 'init') {
    started ??= init(req.indexURL);
    return;
  }
  void (started ?? Promise.resolve()).then(() => handle(req));
});
