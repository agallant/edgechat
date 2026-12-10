import { beforeAll, describe, expect, it } from 'vitest';
import { fakeHistory, settle } from './fake-history';

const h = fakeHistory();
const { entries, listeners } = h;
let nav: typeof import('../src/ui/nav');
beforeAll(async () => {
  nav = await import('../src/ui/nav');
});

describe('navigation', () => {
  it('returns to the chat in one step back, whatever was opened between', async () => {
    nav.go('artifacts');
    nav.openArtifact('a');
    // A copy replaces the open document, so Back still leads to the list.
    nav.openArtifact('b');
    expect(entries).toHaveLength(3);
    nav.closeArtifact();
    expect(location.hash).toBe('#artifacts');
    nav.openArtifact('c');
    nav.go('settings');
    await settle();
    nav.go('chat');
    expect(h.at).toBe(0);
    expect(location.hash).toBe('');
    expect(nav.view.value).toBe('chat');
  });

  it('saves an open document before leaving it, and stays when that fails', async () => {
    nav.go('artifacts');
    await settle();
    nav.openArtifact('d');
    let ok = false;
    const asked: string[] = [];
    const stop = nav.setLeaveGuard(() => {
      asked.push(location.hash);
      return Promise.resolve(ok);
    });
    // The sidebar's Notes button: the save fails, so the document stays open.
    nav.go('notes');
    await settle();
    expect(nav.openArtifactId.value).toBe('d');
    // The browser's back button: also refused, and the document's entry is put back.
    history.back();
    await settle();
    expect(nav.openArtifactId.value).toBe('d');
    expect(location.hash).toBe('#artifacts/d');
    // Saved now: the Artifacts button goes back to the list.
    ok = true;
    nav.go('artifacts');
    await settle();
    expect(nav.openArtifactId.value).toBeNull();
    expect(location.hash).toBe('#artifacts');
    expect(asked.length).toBeGreaterThanOrEqual(3);
    stop();
  });

  it('goes to the list from a copy of a document opened by a link', async () => {
    // A link straight to a document: no list behind it.
    history.pushState(null, '', '#artifacts/e');
    listeners.forEach((l) => l());
    await settle();
    expect(nav.openArtifactId.value).toBe('e');
    const before = { at: h.at, length: entries.length };
    // Duplicating it replaces the entry rather than stacking the copy on the original.
    nav.openArtifact('f');
    expect({ at: h.at, length: entries.length }).toEqual(before);
    nav.closeArtifact();
    expect(location.hash).toBe('#artifacts');
    expect(h.at).toBe(before.at);
    expect(nav.openArtifactId.value).toBeNull();
  });

  it('applies only the latest of several navigations waiting on a save', async () => {
    nav.go('artifacts');
    await settle();
    nav.openArtifact('g');
    const waiting: (() => void)[] = [];
    const stop = nav.setLeaveGuard(() => new Promise<boolean>((r) => waiting.push(() => r(true))));
    // Notes is picked while the save runs, then the browser's back button.
    nav.go('notes');
    history.back();
    await settle();
    waiting.forEach((done) => done());
    await settle();
    // Back came last, so it wins: the list, with the URL to match.
    expect(nav.view.value).toBe('artifacts');
    expect(nav.openArtifactId.value).toBeNull();
    expect(location.hash).toBe('#artifacts');
    stop();
  });

  it('opens the conflict copy over the list when leaving with Back makes one', async () => {
    nav.go('artifacts');
    await settle();
    nav.openArtifact('h');
    let conflict = true;
    const stop = nav.setLeaveGuard(() => {
      if (!conflict) return Promise.resolve(true);
      // As the document view does: the save hit a conflict, so the copy opens in its place.
      conflict = false;
      nav.openArtifact('h-copy');
      return Promise.resolve(false);
    });
    history.back();
    await settle();
    expect(nav.openArtifactId.value).toBe('h-copy');
    expect(location.hash).toBe('#artifacts/h-copy');
    expect(entries[h.at - 1]?.hash).toBe('#artifacts');
    // Back to artifacts reaches the list.
    nav.closeArtifact();
    await settle();
    expect(location.hash).toBe('#artifacts');
    expect(nav.openArtifactId.value).toBeNull();
    stop();
  });
});
