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
  /**
   * Weight variants (dtypes) that finished downloading and started at least once, so they can
   * load offline. Empty when only some files arrived, e.g. a download that was interrupted.
   */
  complete: string[];
}

const COMPLETE_KEY = 'edgechat:complete-models';

function readComplete(): Record<string, string[]> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(COMPLETE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string[]> = {};
    for (const [id, list] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(list)) out[id] = list.filter((d): d is string => typeof d === 'string');
    }
    return out;
  } catch {
    return {};
  }
}

function writeComplete(all: Record<string, string[]>): void {
  try {
    localStorage.setItem(COMPLETE_KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: the model just won't be marked as ready for offline use.
  }
}

/** The file-name suffix transformers.js uses for each dtype's weights, e.g. onnx/model_q4f16.onnx. */
const WEIGHT_SUFFIX: Record<string, string> = {
  q4f16: '_q4f16',
  q8: '_quantized',
  q4: '_q4',
  fp16: '_fp16',
  int8: '_int8',
  uint8: '_uint8',
  bnb4: '_bnb4',
};

/** Files every model needs besides its weights; transformers.js won't start without them. */
const REQUIRED_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];

/** Whether Cache Storage holds everything needed to start this model in this dtype offline. */
async function filesCached(id: string, dtype: string): Promise<boolean> {
  const cache = await openCache();
  if (!cache) return false;
  const suffix = WEIGHT_SUFFIX[dtype] ?? '';
  const files = (await cache.keys())
    .filter((req) => repoFromUrl(req.url) === id)
    .map((req) => new URL(req.url).pathname.split('/resolve/')[1]?.split('/').slice(1).join('/') ?? '');
  const weights = files.some((f) => f.startsWith('onnx/') && f.endsWith(`${suffix}.onnx`));
  return weights && REQUIRED_FILES.every((f) => files.includes(f));
}

/**
 * Record that a model's weights in this dtype are fully cached, once it has loaded. transformers.js
 * carries on when a cache write fails, so a model can load without being stored: check that
 * the weights and the config and tokenizer files are all there first.
 */
export async function markComplete(id: string, dtype: string): Promise<boolean> {
  const generation = generations.get(id) ?? 0;
  if (!(await filesCached(id, dtype))) return false;
  // Deleted while we looked: the cache listing may predate the delete, so don't bring it back.
  if ((generations.get(id) ?? 0) !== generation) return false;
  const all = readComplete();
  const list = all[id] ?? [];
  if (!list.includes(dtype)) all[id] = [...list, dtype];
  writeComplete(all);
  return true;
}

const GPU_FAILED_KEY = 'edgechat:gpu-failed';

function readGpuFailed(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(GPU_FAILED_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Models whose GPU start failed here and that ran on the CPU instead; they go straight to the CPU next time. */
export function gpuFailed(id: string): boolean {
  return readGpuFailed().includes(id);
}

export function markGpuFailed(id: string): void {
  const list = readGpuFailed();
  if (list.includes(id)) return;
  try {
    localStorage.setItem(GPU_FAILED_KEY, JSON.stringify([...list, id]));
  } catch {
    // Not remembered: the next load just tries the GPU again.
  }
}

/** Bumped when a model is deleted, so a completion check that started earlier is dropped. */
const generations = new Map<string, number>();

function forgetComplete(id: string): void {
  generations.set(id, (generations.get(id) ?? 0) + 1);
  const all = readComplete();
  delete all[id];
  writeComplete(all);
  try {
    localStorage.setItem(GPU_FAILED_KEY, JSON.stringify(readGpuFailed().filter((x) => x !== id)));
  } catch {
    // Ignore: worst case the model skips the GPU after being downloaded again.
  }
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
  const complete = readComplete();
  for (const req of await cache.keys()) {
    const id = repoFromUrl(req.url);
    if (!id) continue;
    const res = await cache.match(req);
    const entry = out.get(id) ?? { id, bytes: 0, files: 0, complete: complete[id] ?? [] };
    entry.bytes += res ? await sizeOf(res) : 0;
    entry.files += 1;
    out.set(id, entry);
  }
  return out;
}

export async function deleteCachedModel(id: string): Promise<void> {
  forgetComplete(id);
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
