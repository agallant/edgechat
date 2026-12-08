/**
 * Which models are downloaded, how much space they use, and deleting them. transformers.js keeps
 * every file it fetches in the "transformers-cache" Cache Storage bucket, keyed by its Hub URL
 * (https://huggingface.co/<repo>/resolve/<rev>/<file>), so we can read that directly without
 * loading the library on the main thread.
 */
const CACHE_NAME = 'transformers-cache';

export interface CachedModel {
  id: string;
  bytes: number;
  files: number;
}

/** The repo id a cached Hub URL belongs to, or null for anything else (e.g. the ORT runtime). */
export function repoFromUrl(url: string): string | null {
  const m = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\//.exec(url);
  return m?.[1] ?? null;
}

async function openCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function sizeOf(res: Response): Promise<number> {
  const header = Number(res.headers.get('content-length'));
  if (header > 0) return header;
  return (await res.blob()).size;
}

export async function listCachedModels(): Promise<Map<string, CachedModel>> {
  const out = new Map<string, CachedModel>();
  const cache = await openCache();
  if (!cache) return out;
  for (const req of await cache.keys()) {
    const id = repoFromUrl(req.url);
    if (!id) continue;
    const res = await cache.match(req);
    const entry = out.get(id) ?? { id, bytes: 0, files: 0 };
    entry.bytes += res ? await sizeOf(res) : 0;
    entry.files += 1;
    out.set(id, entry);
  }
  return out;
}

export async function deleteCachedModel(id: string): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  for (const req of await cache.keys()) {
    if (repoFromUrl(req.url) === id) await cache.delete(req);
  }
}

export interface StorageInfo {
  usage: number;
  quota: number;
  persisted: boolean;
}

export async function storageInfo(): Promise<StorageInfo | null> {
  if (!navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  const persisted = (await navigator.storage.persisted?.()) ?? false;
  return { usage, quota, persisted };
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistence(): Promise<boolean> {
  return (await navigator.storage?.persist?.()) ?? false;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}
