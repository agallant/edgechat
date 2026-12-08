import { signal } from '@preact/signals';
import { deleteCachedModel, listCachedModels, storageInfo, type CachedModel, type StorageInfo } from './cache';
import { engine, unloadModel } from './engine';

/** Models with files on this device, and how much space everything uses. */
export const downloaded = signal<Map<string, CachedModel>>(new Map());
export const storage = signal<StorageInfo | null>(null);

export async function refreshLibrary(): Promise<void> {
  const [models, info] = await Promise.all([listCachedModels().catch(() => new Map()), storageInfo().catch(() => null)]);
  downloaded.value = models;
  storage.value = info;
}

export async function removeModel(id: string): Promise<void> {
  const s = engine.value;
  if ((s.kind === 'ready' || s.kind === 'loading') && s.modelId === id) unloadModel();
  await deleteCachedModel(id);
  await refreshLibrary();
}
