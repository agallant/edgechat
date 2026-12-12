/// <reference lib="webworker" />
import { CHUNK_BYTES, KNOWLEDGE_DIR, type FilesEvent, type FilesRequest } from './files-protocol';

/**
 * Writes collections into the Origin Private File System. Runs in a worker because the
 * synchronous access handle, the one way to write there that every current browser (Safari
 * included) supports, only exists in workers. Files are written a chunk at a time, so a file of
 * many gigabytes never sits in memory.
 */

const cancelled = new Set<string>();

function post(ev: FilesEvent): void {
  postMessage(ev);
}

async function dir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(KNOWLEDGE_DIR, { create: true });
}

async function copy(id: string, name: string, file: Blob): Promise<void> {
  const handle = await (await dir()).getFileHandle(name, { create: true });
  const access = await handle.createSyncAccessHandle();
  let ok = false;
  try {
    access.truncate(0);
    for (let at = 0; at < file.size; ) {
      if (cancelled.has(id)) throw new Error('Cancelled');
      const chunk = new Uint8Array(await file.slice(at, at + CHUNK_BYTES).arrayBuffer());
      // Reading can take a while: a stop asked for meanwhile wins over writing it.
      if (cancelled.has(id)) throw new Error('Cancelled');
      let written = 0;
      while (written < chunk.length) written += access.write(chunk.subarray(written), { at: at + written });
      at += chunk.length;
      post({ type: 'progress', id, done: at, total: file.size });
    }
    access.flush();
    if (cancelled.has(id)) throw new Error('Cancelled');
    ok = true;
  } finally {
    access.close();
    if (!ok) await (await dir()).removeEntry(name).catch(() => undefined);
  }
}

self.addEventListener('message', (e: MessageEvent<FilesRequest>) => {
  // Only the page that started this worker can talk to it.
  if (e.origin && e.origin !== self.location.origin) return;
  const req = e.data;
  if (req.type === 'cancel') {
    cancelled.add(req.id);
    return;
  }
  copy(req.id, req.name, req.file).then(
    () => post({ type: 'done', id: req.id }),
    (err: unknown) => {
      const cancel = cancelled.has(req.id);
      post({ type: 'error', id: req.id, cancelled: cancel, message: err instanceof Error ? err.message : String(err) });
    },
  ).finally(() => cancelled.delete(req.id));
});
