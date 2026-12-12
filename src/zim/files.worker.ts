/// <reference lib="webworker" />
import { checkedDownloadUrl } from './catalog';
import { CHUNK_BYTES, KNOWLEDGE_DIR, type FilesEvent, type FilesRequest } from './files-protocol';

/**
 * Writes collections into the Origin Private File System: a file picked on the device, or one
 * downloaded from Kiwix. Runs in a worker because the synchronous access handle, the one way to
 * write there that every current browser (Safari included) supports, only exists in workers.
 * Data goes to disk as it arrives, so a file of many gigabytes never sits in memory, and a
 * download carries on from where it stopped.
 */

const stopping = new Map<string, 'cancel' | 'pause'>();
const aborts = new Map<string, AbortController>();
/** Jobs under way: a stop for anything else (one the page stopped before sending) is ignored. */
const active = new Set<string>();

function post(ev: FilesEvent): void {
  postMessage(ev);
}

async function dir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(KNOWLEDGE_DIR, { create: true });
}

function writeAll(access: FileSystemSyncAccessHandle, data: Uint8Array, at: number): void {
  let written = 0;
  while (written < data.length) written += access.write(data.subarray(written), { at: at + written });
}

/** Run `job` with the file open for writing; delete the file unless it finishes or is paused. */
async function withFile(id: string, name: string, job: (access: FileSystemSyncAccessHandle) => Promise<void>): Promise<void> {
  const handle = await (await dir()).getFileHandle(name, { create: true });
  const access = await handle.createSyncAccessHandle();
  let keep = false;
  try {
    await job(access);
    access.flush();
    // A cancel asked for while the last of it was written still wins.
    if (stopping.get(id) === 'cancel') throw new Error('Cancelled');
    keep = true;
  } catch (err) {
    keep = stopping.get(id) === 'pause' || (err instanceof Error && err.name === 'NetworkLost');
    if (keep) access.flush();
    throw err;
  } finally {
    access.close();
    if (!keep) await (await dir()).removeEntry(name).catch(() => undefined);
  }
}

function checkStop(id: string): void {
  const why = stopping.get(id);
  if (why) throw new Error(why === 'pause' ? 'Paused' : 'Cancelled');
}

async function copy(id: string, name: string, file: Blob): Promise<void> {
  await withFile(id, name, async (access) => {
    access.truncate(0);
    for (let at = 0; at < file.size; ) {
      checkStop(id);
      const chunk = new Uint8Array(await file.slice(at, at + CHUNK_BYTES).arrayBuffer());
      // Reading can take a while: a stop asked for meanwhile wins over writing it.
      checkStop(id);
      writeAll(access, chunk, at);
      at += chunk.length;
      post({ type: 'progress', id, done: at, total: file.size });
    }
  });
}

/**
 * Download `url` into the file, carrying on from what's there. `estimate` is the size from
 * Kiwix's catalog, which is rounded; the server's own figure (Content-Length, Content-Range)
 * decides when the file is complete.
 */
async function download(id: string, name: string, url: string, estimate: number): Promise<void> {
  // Only ever a ZIM file from Kiwix's own server, whatever the page asks for.
  const from = checkedDownloadUrl(url);
  if (!from) throw new Error('That isn’t a download from Kiwix.');
  await withFile(id, name, async (access) => {
    let at = access.getSize();
    post({ type: 'progress', id, done: at, total: Math.max(estimate, at) });
    const abort = new AbortController();
    aborts.set(id, abort);
    let res: Response;
    try {
      res = await fetch(from, { headers: at ? { Range: `bytes=${at}-` } : {}, signal: abort.signal });
    } catch (err) {
      checkStop(id);
      // Offline or the connection dropped: keep what's written, to resume.
      throw err instanceof Error && err.name === 'AbortError' ? err : lost('The download stopped: check your connection, then resume it.');
    }
    let total: number;
    if (res.status === 416) {
      // Asked to carry on past the end: it's all here already.
      total = Number(/\/(\d+)$/.exec(res.headers.get('Content-Range') ?? '')?.[1]);
      if (total !== at) throw new Error('The partly downloaded file doesn’t match the one on the server. Delete it and start again.');
      return;
    }
    if (res.status === 206) {
      const range = /bytes (\d+)-\d+\/(\d+)/.exec(res.headers.get('Content-Range') ?? '');
      if (!range || Number(range[1]) !== at) throw new Error('The server sent the wrong part of the file.');
      total = Number(range[2]);
    } else if (res.status === 200) {
      // The whole file, from the start (a server that ignores ranges sends this too).
      access.truncate(0);
      at = 0;
      total = Number(res.headers.get('Content-Length'));
    } else if (res.status === 408 || res.status === 429 || res.status >= 500) {
      // Busy or briefly down: worth trying again, so what's written is kept.
      throw lost(`Kiwix’s server is busy (it answered ${res.status}). Resume the download in a while.`);
    } else {
      throw new Error(`Kiwix’s server answered ${res.status}.`);
    }
    if (!Number.isFinite(total) || total <= 0) total = estimate;
    if (!res.body) throw new Error('The download had no content.');
    const reader = res.body.getReader();
    let last = 0;
    try {
      for (;;) {
        checkStop(id);
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          checkStop(id);
          throw lost('The download stopped: check your connection, then resume it.');
        }
        if (chunk.done) break;
        if (at + chunk.value.length > total) throw new Error('The server sent more than the file’s size.');
        writeAll(access, chunk.value, at);
        at += chunk.value.length;
        // A few updates a second is plenty.
        const now = performance.now();
        if (now - last > 250) {
          last = now;
          post({ type: 'progress', id, done: at, total });
        }
      }
    } finally {
      reader.cancel().catch(() => undefined);
    }
    if (at !== total) throw lost('The download stopped early: resume it to carry on.');
    post({ type: 'progress', id, done: at, total });
  });
}

/** A stop that resuming can fix: what's written is kept. */
function lost(message: string): Error {
  const e = new Error(message);
  e.name = 'NetworkLost';
  return e;
}

self.addEventListener('message', (e: MessageEvent<FilesRequest>) => {
  // Only the page that started this worker can talk to it.
  if (e.origin && e.origin !== self.location.origin) return;
  const req = e.data;
  if (req.type === 'cancel' || req.type === 'pause') {
    if (!active.has(req.id)) return;
    stopping.set(req.id, req.type);
    aborts.get(req.id)?.abort();
    return;
  }
  active.add(req.id);
  const job = req.type === 'copy' ? copy(req.id, req.name, req.file) : download(req.id, req.name, req.url, req.size);
  job
    .then(
      () => post({ type: 'done', id: req.id }),
      (err: unknown) => {
        const why = stopping.get(req.id);
        const lost = err instanceof Error && err.name === 'NetworkLost';
        post({
          type: 'error',
          id: req.id,
          cancelled: why === 'cancel',
          paused: why === 'pause' || lost,
          message: err instanceof Error ? err.message : String(err),
        });
      },
    )
    .finally(() => {
      stopping.delete(req.id);
      aborts.delete(req.id);
      active.delete(req.id);
    });
});
