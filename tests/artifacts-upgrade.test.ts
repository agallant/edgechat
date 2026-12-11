import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('artifact store upgrade', () => {
  it('starts the revision counter above the revisions documents already have', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    // A database from before the counter, holding a document at revision 7.
    const old = await openDB('edgechat-artifacts', 1, {
      upgrade(d) {
        d.createObjectStore('artifacts', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
      },
    });
    const { newDoc, saveArtifact } = await import('../src/artifacts/store');
    const doc = { ...newDoc('Old', 'text', 1000), rev: 7 };
    await old.put('artifacts', doc);
    old.close();

    const fresh = await saveArtifact(newDoc('New', 'text', 2000), 2000);
    expect(fresh.kind === 'saved' && fresh.artifact.rev).toBe(8);
    const again = await saveArtifact({ ...doc, content: 'more' }, 3000);
    expect(again.kind === 'saved' && again.artifact.rev).toBe(9);
  });
});
