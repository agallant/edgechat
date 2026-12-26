/// <reference lib="webworker" />
/**
 * Builds a collection's word index off the page: reads every article from the file in the private
 * file system, then writes the index to IndexedDB. One build at a time; a cancel stops it.
 */
import { blobSource, ZimArchive } from './archive';
import { KNOWLEDGE_DIR } from './files-protocol';
import { buildIndex } from './fulltext';
import { indexEpoch, saveIndex } from './fulltext-store';
import type { IndexEvent, IndexRequest } from './index-protocol';

declare const self: DedicatedWorkerGlobalScope;

const running = new Map<string, AbortController>();
const post = (e: IndexEvent) => self.postMessage(e);

self.addEventListener('message', (e: MessageEvent<IndexRequest>) => {
  // Only this page can reach a dedicated worker; the check keeps that explicit, as in the other workers.
  if (e.origin && e.origin !== self.location.origin) return;
  const req = e.data;
  if (req.type === 'cancel') {
    running.get(req.id)?.abort();
    return;
  }
  void build(req.id, req.file);
});

async function build(id: string, name: string): Promise<void> {
  const ctrl = new AbortController();
  running.set(id, ctrl);
  try {
    // A removal of this index from now on, in any tab, voids this build's save.
    const epoch = await indexEpoch(id);
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(KNOWLEDGE_DIR);
    const file = await (await dir.getFileHandle(name)).getFile();
    const archive = await ZimArchive.open(blobSource(file));
    const built = await buildIndex(archive, {
      signal: ctrl.signal,
      onProgress: ({ done, total }) => post({ type: 'progress', id, phase: 'reading', done, total }),
    });
    if (ctrl.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    const meta = await saveIndex(id, built, {
      signal: ctrl.signal,
      epoch,
      onProgress: (done, total) => post({ type: 'progress', id, phase: 'saving', done, total }),
    });
    post({ type: 'done', id, meta });
  } catch (err) {
    const cancelled = ctrl.signal.aborted;
    post({ type: 'error', id, cancelled, message: cancelled ? 'Stopped.' : err instanceof Error ? err.message : String(err) });
  } finally {
    running.delete(id);
  }
}
