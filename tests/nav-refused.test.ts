import { beforeAll, describe, expect, it } from 'vitest';
import { fakeHistory, settle } from './fake-history';

// A document opened from the list, which was opened from the chat.
const h = fakeHistory([
  { state: null, hash: '' },
  { state: { edgechatBack: 1 }, hash: '#artifacts' },
  { state: { edgechatBack: 2, edgechatArtifact: true }, hash: '#artifacts/a' },
]);
let nav: typeof import('../src/ui/nav');
beforeAll(async () => {
  nav = await import('../src/ui/nav');
});

/** A leave guard whose saves wait until `finish` is called, then all answer `ok`. */
function pendingGuard() {
  const waiting: ((ok: boolean) => void)[] = [];
  const stop = nav.setLeaveGuard(() => new Promise<boolean>((r) => waiting.push(r)));
  return {
    stop,
    async finish(ok: boolean) {
      await settle();
      waiting.splice(0).forEach((r) => r(ok));
      await settle();
    },
  };
}

describe('navigation refused by a failed save', () => {
  it('puts the document back where Back left off, with history that still leads to the chat', async () => {
    const guard = pendingGuard();
    // Back twice while the save runs, and both saves fail.
    history.back();
    history.back();
    await guard.finish(false);
    expect(nav.openArtifactId.value).toBe('a');
    expect(location.hash).toBe('#artifacts/a');
    expect(h.at).toBe(1);
    // A browser ignores a step back past the start, so the entry must count from where it is.
    expect(history.state).toMatchObject({ edgechatBack: 1 });
    guard.stop();
    // Saved now: Chat is one step back from here.
    nav.go('chat');
    await settle();
    expect(h.at).toBe(0);
    expect(location.hash).toBe('');
    expect(nav.view.value).toBe('chat');
  });

  it('brings the document URL back when the latest of several ways out is refused', async () => {
    nav.go('artifacts');
    await settle();
    nav.openArtifact('b');
    const guard = pendingGuard();
    // Back, then Notes, while the save runs; both fail.
    history.back();
    nav.go('notes');
    await guard.finish(false);
    expect(nav.openArtifactId.value).toBe('b');
    expect(location.hash).toBe('#artifacts/b');
    guard.stop();
    // Back to artifacts reaches the list behind it.
    nav.closeArtifact();
    await settle();
    expect(location.hash).toBe('#artifacts');
    expect(nav.openArtifactId.value).toBeNull();
  });
});
