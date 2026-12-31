/// <reference lib="webworker" />
/**
 * Python for notebooks: Pyodide, loaded from the app's own `pyodide/` folder, running EdgeChat's
 * notebook runtime (runtime.py). Packages a cell imports (numpy, pandas…) come from Pyodide's CDN
 * the first time, then from the service worker's cache. Requests are handled one at a time. A run can't be interrupted
 * in place (that needs SharedArrayBuffer, which GitHub Pages can't enable), so Stop ends this worker.
 */
import type { PyodideAPI } from 'pyodide';
import { packageNames, packagesFailed, withDownloadError } from './packages';
import type { CellResult, PyEvent, PyRequest } from './protocol';
import runtimeSource from './runtime.py?raw';

declare const self: DedicatedWorkerGlobalScope;

const post = (e: PyEvent) => self.postMessage(e);
let py: PyodideAPI | null = null;
let call: ((name: string, ...args: string[]) => string) | null = null;

async function init(indexURL: string, packageBaseUrl: string): Promise<void> {
  try {
    const { loadPyodide } = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as typeof import('pyodide');
    py = await loadPyodide({ indexURL, packageBaseUrl, stdout: () => undefined, stderr: () => undefined });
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

async function handle(req: PyRequest): Promise<void> {
  if (req.type === 'forget') {
    call?.('forget', JSON.stringify(req.defs));
    return;
  }
  if (req.type === 'init') return;
  try {
    if (!call) throw new Error('Python isn’t ready.');
    if (req.type === 'analyze') {
      const cells = req.cells.map((c) => ({ id: c.id, ...(JSON.parse(call!('analyze', c.code)) as { defs?: string[]; refs?: string[]; missing?: string[]; error?: string }) }));
      post({ type: 'analyzed', id: req.id, cells: cells.map((c) => ({ id: c.id, defs: c.defs ?? [], refs: c.refs ?? [], missing: c.missing, error: c.error })) });
    } else if (req.type === 'imports') {
      const modules = new Set(req.cells.flatMap((code) => JSON.parse(call!('imports', code)) as string[]));
      post({ type: 'imported', id: req.id, modules: [...modules].sort() });
    } else if (req.type === 'parse-marimo') {
      const out = JSON.parse(call('parse_marimo', req.source)) as { cells?: string[]; error?: string };
      if (out.error) throw new Error(out.error);
      post({ type: 'parsed', id: req.id, cells: out.cells ?? [] });
    } else {
      // A failed download doesn't stop the cell: an import inside `try` may have a fallback. The
      // reason is shown only if the cell then fails on a missing module.
      const failed = await loadImports(req.code);
      const result = JSON.parse(call('run_cell', req.code, JSON.stringify(req.refs), JSON.stringify(req.defs))) as CellResult;
      post({ type: 'ran', id: req.id, result: failed ? withDownloadError(result, failed) : result });
    }
  } catch (err) {
    post({ type: 'failed', id: req.id, message: err instanceof Error ? err.message : String(err) });
  }
}

/** Download the packages `code` imports that Pyodide has but hasn't loaded yet; says why if that failed. */
async function loadImports(code: string): Promise<string | null> {
  if (!py) return null;
  const errors: string[] = [];
  let names: string[] = [];
  try {
    await py.loadPackagesFromImports(code, {
      messageCallback: (m) => {
        const found = packageNames(m);
        if (found.length) {
          names = found;
          post({ type: 'packages', names });
        }
      },
      errorCallback: (m) => errors.push(m),
    });
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    if (names.length) post({ type: 'packages', names: [] });
  }
  return errors.length ? packagesFailed(names, errors, navigator.onLine) : null;
}

let started: Promise<void> | null = null;
/** Requests run in order: one waits for the one before, packages downloads included. */
let queue: Promise<void> = Promise.resolve();
self.addEventListener('message', (e: MessageEvent<PyRequest>) => {
  // Only the page that started this worker can post to it; this keeps to the other workers' rule.
  if (e.origin && e.origin !== self.location.origin) return;
  const req = e.data;
  if (req.type === 'init') {
    started ??= init(req.indexURL, req.packageBaseUrl);
    return;
  }
  const before = started ?? Promise.resolve();
  queue = queue.then(() => before).then(() => handle(req));
});
