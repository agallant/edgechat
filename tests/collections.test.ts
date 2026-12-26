import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildZim, html, type Item } from './zim-fixture';

/**
 * Adding, removing and tidying collections, with the browser's parts faked: localStorage (shared
 * by "tabs"), the private file system, Web Locks and the files worker.
 */

const KEY = 'edgechat:knowledge';

const items: Item[] = [
  { ns: 'C', path: 'Water', title: 'Water', mime: 'text/html', content: html('Water', '<p>Water is wet.</p>') },
  { ns: 'M', path: 'Title', mime: 'text/plain', content: 'Tiny' },
];
const zimFile = () => new File([buildZim(items) as BlobPart], 'tiny.zim');

let store: Map<string, string>;
let failWrites: boolean;
let files: Set<string>;
/** What a file holds, where a test needs it read back (empty otherwise). */
let contents: Map<string, Blob>;
let copies: string[];
let downloadsRun: string[];
let held: Promise<void> | null;
let onStorage: ((e: { key: string; newValue: string | null }) => void) | null;

function fakeBrowser() {
  store = new Map();
  failWrites = false;
  files = new Set();
  contents = new Map();
  copies = [];
  downloadsRun = [];
  held = null;
  onStorage = null;
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: typeof onStorage) => {
      if (type === 'storage') onStorage = fn;
    },
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (failWrites) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      store.set(k, v);
    },
  });
  const dir = {
    getFileHandle: async (name: string) => {
      if (!files.has(name)) throw new DOMException('Not found', 'NotFoundError');
      return { getFile: async () => new File([contents.get(name) ?? new Blob([])], name) };
    },
    removeEntry: async (name: string) => void files.delete(name),
    keys: async function* () {
      yield* [...files];
    },
  };
  // Web Locks, one queue per lock name as in the browser.
  const queues = new Map<string, Promise<unknown>>();
  const locked = new Set<string>();
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }), persisted: async () => true },
    locks: {
      request: (name: string, a: unknown, b?: unknown) => {
        const opts = (b ? a : {}) as { ifAvailable?: boolean };
        const fn = (b ?? a) as (lock: object | null) => Promise<unknown>;
        if (opts.ifAvailable && locked.has(name)) return fn(null);
        const run = (queues.get(name) ?? Promise.resolve()).then(async () => {
          locked.add(name);
          try {
            if (held) await held;
            return await fn({});
          } finally {
            locked.delete(name);
          }
        });
        queues.set(name, run.catch(() => undefined));
        return run;
      },
    },
  });
  vi.stubGlobal(
    'Worker',
    class {
      private listeners: ((e: { data: unknown }) => void)[] = [];
      addEventListener(type: string, fn: (e: { data: unknown }) => void) {
        if (type === 'message') this.listeners.push(fn);
      }
      postMessage(req: { type: string; id: string; name?: string }) {
        if (req.type === 'download') {
          downloadsRun.push(req.name!);
          contents.set(req.name!, zimFile());
        } else if (req.type === 'copy') {
          copies.push(req.name!);
        } else {
          return;
        }
        files.add(req.name!);
        setTimeout(() => this.listeners.forEach((l) => l({ data: { type: 'done', id: req.id } })), 0);
      }
    },
  );
}

async function load() {
  vi.resetModules();
  return { ...(await import('../src/zim/collections')), ...(await import('../src/zim/archive')) };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

beforeEach(fakeBrowser);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('adding a collection', () => {
  it('adds it to the list and keeps the file', async () => {
    const k = await load();
    const c = await k.addFromFile(zimFile());
    expect(c.title).toBe('Tiny');
    expect(k.collections.value.map((x) => x.id)).toEqual([c.id]);
    expect(JSON.parse(store.get(KEY)!)).toHaveLength(1);
    expect(files).toEqual(new Set([c.file]));
  });

  it('fails, and frees the space, when the list can’t be saved', async () => {
    const k = await load();
    failWrites = true;
    await expect(k.addFromFile(zimFile())).rejects.toThrow('couldn’t be saved');
    expect(copies).toHaveLength(1);
    expect(files.size).toBe(0);
    expect(k.collections.value).toEqual([]);
    expect(k.adding.value).toBeNull();
  });

  it('fails, and frees the space, when there’s no storage to save the list in', async () => {
    vi.stubGlobal('localStorage', undefined);
    const k = await load();
    await expect(k.addFromFile(zimFile())).rejects.toThrow('couldn’t be saved');
    expect(copies).toHaveLength(1);
    expect(files.size).toBe(0);
    expect(k.collections.value).toEqual([]);
  });

  it('isn’t offered without Web Locks, so two tabs can’t overwrite each other’s list', async () => {
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    const k = await load();
    expect(k.canStoreCollections()).toBe(false);
    await expect(k.addFromFile(zimFile())).rejects.toThrow('can’t keep offline collections');
    expect(copies).toEqual([]);
  });

  it('keeps both tabs’ additions when they overlap', async () => {
    // Two tabs (two loads of the module sharing storage) add at the same moment.
    const tabA = await load();
    const addA = tabA.addFromFile(zimFile());
    const tabB = await load();
    const addB = tabB.addFromFile(zimFile());
    const [a, b] = await Promise.all([addA, addB]);
    expect(JSON.parse(store.get(KEY)!).map((x: { id: string }) => x.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('turns away a file whose metadata can’t be read', async () => {
    const k = await load();
    vi.spyOn(k.ZimArchive.prototype, 'metadata').mockRejectedValue(new k.ZimError('This file uses xz compression.'));
    await expect(k.addFromFile(zimFile())).rejects.toThrow('xz');
    expect(copies).toEqual([]);
  });

  it('allows one at a time from the very first moment', async () => {
    const k = await load();
    const first = k.addFromFile(zimFile());
    await expect(k.addFromFile(zimFile())).rejects.toThrow('Another collection');
    await first;
    expect(k.collections.value).toHaveLength(1);
  });

  it('keeps what another tab added meanwhile', async () => {
    const k = await load();
    const other = { id: 'other', file: 'other.zim', title: 'Other', size: 1, addedAt: 1 };
    files.add('other.zim');
    store.set(KEY, JSON.stringify([other]));
    await k.addFromFile(zimFile());
    expect(JSON.parse(store.get(KEY)!).map((x: { id: string }) => x.id)[0]).toBe('other');
    expect(k.collections.value).toHaveLength(2);
  });

  it('stops before copying when stopped while waiting for the lock', async () => {
    const k = await load();
    let release!: () => void;
    held = new Promise((r) => (release = r));
    const adding = k.addFromFile(zimFile());
    const settled = adding.catch((e: Error) => e);
    await tick();
    expect(k.adding.value).not.toBeNull();
    k.cancelAdd();
    release();
    expect(((await settled) as Error).message).toBe('Cancelled.');
    expect(copies).toEqual([]);
    expect(k.collections.value).toEqual([]);
  });
});

describe('other tabs', () => {
  it('shows the list as saved now, not the older one an event carries', async () => {
    const k = await load();
    const b = { id: 'b', file: 'b.zim', title: 'B', size: 1, addedAt: 1 };
    // Tab B saved [B] (event queued here), then this tab saved [B, A] before the event ran.
    store.set(KEY, JSON.stringify([b]));
    const c = await k.addFromFile(zimFile());
    onStorage!({ key: KEY, newValue: JSON.stringify([b]) });
    expect(k.collections.value.map((x) => x.id)).toEqual(['b', c.id]);
  });
});

describe('removing and tidying', () => {
  it('removes from the saved list without dropping another tab’s addition', async () => {
    const k = await load();
    const c = await k.addFromFile(zimFile());
    const other = { id: 'other', file: 'other.zim', title: 'Other', size: 1, addedAt: 1 };
    store.set(KEY, JSON.stringify([...JSON.parse(store.get(KEY)!), other]));
    await k.removeCollection(c.id);
    expect(JSON.parse(store.get(KEY)!).map((x: { id: string }) => x.id)).toEqual(['other']);
    expect(files.has(c.file)).toBe(false);
  });

  it('tidies by the list as saved now, not as this tab loaded it', async () => {
    const k = await load();
    // Another tab added this after this one started.
    const other = { id: 'other', file: 'other.zim', title: 'Other', size: 1, addedAt: 1 };
    files.add('other.zim').add('leftover.zim');
    store.set(KEY, JSON.stringify([other, { ...other, id: 'gone', file: 'gone.zim' }]));
    await k.tidyCollections();
    expect(files).toEqual(new Set(['other.zim']));
    expect(JSON.parse(store.get(KEY)!).map((x: { id: string }) => x.id)).toEqual(['other']);
  });
});

describe('downloading from Kiwix', () => {
  const DOWNLOADS = 'edgechat:knowledge-downloads';
  const entry = { name: 'tiny', title: 'Tiny', about: 'A tiny one.', approxBytes: 1000, suits: 'try' as const };
  const live = { file: 'tiny_2026-12.zim', bytes: 1000 };
  const saved = () => JSON.parse(store.get(DOWNLOADS) ?? '[]') as { id: string; file: string; done: number }[];

  it('adds the finished download to the list and forgets it as a download', async () => {
    const k = await load();
    const c = await k.startDownload(entry, live);
    expect(c?.title).toBe('Tiny');
    expect(downloadsRun).toEqual([c!.file]);
    expect(JSON.parse(store.get(KEY)!).map((x: { id: string }) => x.id)).toEqual([c!.id]);
    expect(saved()).toEqual([]);
    expect(k.adding.value).toBeNull();
  });

  it('frees the space when the finished download can’t be saved to the list', async () => {
    vi.stubGlobal('localStorage', undefined);
    const k = await load();
    await expect(k.startDownload(entry, live)).rejects.toThrow('couldn’t be saved');
    expect(files.size).toBe(0);
  });

  it('pauses before starting when paused while waiting for the lock', async () => {
    const k = await load();
    let release!: () => void;
    held = new Promise((r) => (release = r));
    const started = k.startDownload(entry, live);
    await tick();
    k.pauseDownload();
    release();
    expect(await started).toBeNull();
    expect(downloadsRun).toEqual([]);
    expect(saved()).toHaveLength(1);
    expect(k.adding.value).toBeNull();
  });

  it('allows one transfer at a time', async () => {
    const k = await load();
    const adding = k.addFromFile(zimFile());
    await expect(k.startDownload(entry, live)).rejects.toThrow('Another collection');
    await adding;
    expect(saved()).toEqual([]);
  });

  it('keeps another tab’s paused download when tidying, with how far it got', async () => {
    const k = await load();
    const d = { id: 'd', file: 'd.zim', key: 'tiny', title: 'Tiny', url: 'https://mirror.download.kiwix.org/zim/tiny.zim', size: 1000, done: 0 };
    store.set(DOWNLOADS, JSON.stringify([d]));
    files.add('d.zim').add('leftover.zim');
    contents.set('d.zim', new Blob([new Uint8Array(400)]));
    await k.tidyCollections();
    expect(files).toEqual(new Set(['d.zim']));
    expect(saved()).toEqual([{ ...d, done: 400 }]);
  });

  const paused = { id: 'd', file: 'd.zim', key: 'tiny', title: 'Tiny', url: 'https://mirror.download.kiwix.org/zim/tiny.zim', size: 1000, done: 400 };

  it('doesn’t start a download that can’t be saved to the list', async () => {
    const k = await load();
    failWrites = true;
    await expect(k.startDownload(entry, live)).rejects.toThrow('couldn’t be saved');
    expect(downloadsRun).toEqual([]);
    expect(k.downloads.value).toEqual([]);
  });

  it('resumes only when what’s left fits, keeping what’s downloaded otherwise', async () => {
    const k = await load();
    store.set(DOWNLOADS, JSON.stringify([paused]));
    files.add('d.zim');
    contents.set('d.zim', new Blob([new Uint8Array(400)]));
    let quota = 500;
    Object.assign(navigator.storage, { estimate: async () => ({ quota, usage: 0 }) });
    await expect(k.resumeDownload('d')).rejects.toThrow('Not enough space');
    expect(downloadsRun).toEqual([]);
    expect(saved()).toEqual([paused]);
    // 600 bytes left, not the whole 1000, have to fit.
    quota = 700;
    expect((await k.resumeDownload('d'))?.id).toBe('d');
    expect(downloadsRun).toEqual(['d.zim']);
  });

  it('checks the space against the file on disk, which may be ahead of the saved progress', async () => {
    const k = await load();
    store.set(DOWNLOADS, JSON.stringify([{ ...paused, done: 0 }]));
    files.add('d.zim');
    contents.set('d.zim', new Blob([new Uint8Array(800)]));
    Object.assign(navigator.storage, { estimate: async () => ({ quota: 300, usage: 0 }) });
    expect((await k.resumeDownload('d'))?.id).toBe('d');
    expect(downloadsRun).toEqual(['d.zim']);
  });

  it('doesn’t fetch again what another tab finished while this one waited', async () => {
    const k = await load();
    store.set(DOWNLOADS, JSON.stringify([paused]));
    let release!: () => void;
    held = new Promise((r) => (release = r));
    const resumed = k.resumeDownload('d');
    await tick();
    store.set(DOWNLOADS, '[]');
    store.set(KEY, JSON.stringify([{ id: 'd', file: 'd.zim', title: 'Tiny', size: 1000, addedAt: 1 }]));
    release();
    expect(await resumed).toBeNull();
    expect(downloadsRun).toEqual([]);
    expect(JSON.parse(store.get(KEY)!)).toHaveLength(1);
  });

  it('keeps the file when another tab finished the download being deleted', async () => {
    const k = await load();
    k.downloads.value = [paused];
    store.set(KEY, JSON.stringify([{ id: 'd', file: 'd.zim', title: 'Tiny', size: 1000, addedAt: 1 }]));
    files.add('d.zim');
    await k.discardDownload('d');
    expect(files).toEqual(new Set(['d.zim']));
    expect(k.downloads.value).toEqual([]);
  });

  it('deletes a paused download from the saved list, keeping another tab’s', async () => {
    const k = await load();
    const d = { id: 'd', file: 'd.zim', key: 'tiny', title: 'Tiny', url: 'https://mirror.download.kiwix.org/zim/tiny.zim', size: 1000, done: 10 };
    store.set(DOWNLOADS, JSON.stringify([d]));
    k.downloads.value = [d];
    store.set(DOWNLOADS, JSON.stringify([d, { ...d, id: 'e', file: 'e.zim', key: 'other' }]));
    files.add('d.zim').add('e.zim');
    await k.discardDownload('d');
    expect(saved().map((x) => x.id)).toEqual(['e']);
    expect(files).toEqual(new Set(['e.zim']));
  });
});
