import { signal } from '@preact/signals';
import { deleteCachedModel, listCachedModels, storageInfo, type CachedModel, type StorageInfo } from './cache';
import { engine, unloadModel } from './engine';

/** Models with files on this device, and how much space everything uses. */
export const downloaded = signal<Map<string, CachedModel>>(new Map());
export const storage = signal<StorageInfo | null>(null);

let generation = 0;
let latest: Promise<void> = Promise.resolve();

/**
 * Rescan downloads and storage. Only the latest scan publishes, so a slow older scan can't bring
 * back a deleted model; a superseded call resolves when the newer one has published, so callers
 * that await it always see fresh results.
 */
export function refreshLibrary(): Promise<void> {
  const mine = ++generation;
  const run = (async () => {
    const [models, info] = await Promise.all([
      listCachedModels().catch(() => new Map<string, CachedModel>()),
      storageInfo().catch(() => null),
    ]);
    if (mine !== generation) return latest;
    downloaded.value = models;
    storage.value = info;
  })();
  latest = run;
  return run;
}

export async function removeModel(id: string): Promise<void> {
  const s = engine.value;
  if ((s.kind === 'ready' || s.kind === 'loading') && s.modelId === id) unloadModel();
  await deleteCachedModel(id);
  await refreshLibrary();
}
