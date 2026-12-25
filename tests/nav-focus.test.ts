import { beforeAll, describe, expect, it } from 'vitest';
import { fakeHistory, settle } from './fake-history';

// A document open from the list, which was opened from the chat.
fakeHistory([
  { state: null, hash: '' },
  { state: { edgechatBack: 1 }, hash: '#artifacts' },
  { state: { edgechatBack: 2, edgechatArtifact: true }, hash: '#artifacts/a' },
]);
let nav: typeof import('../src/ui/nav');
beforeAll(async () => {
  nav = await import('../src/ui/nav');
});

/** A leave guard whose saves wait until `finish` is called. */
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

const hit = { conversationId: 'c1', messageId: 'm1' };

describe('a pending jump to a search result', () => {
  it('is dropped when the chat navigation is refused, or another navigation supersedes it', async () => {
    const guard = pendingGuard();
    nav.focusMessage.value = hit;
    nav.go('chat');
    await guard.finish(false);
    expect(nav.focusMessage.value).toBeNull();

    // Settings chosen while the save for the chat navigation runs.
    nav.focusMessage.value = hit;
    nav.go('chat');
    nav.go('settings');
    await guard.finish(true);
    expect(nav.view.value).toBe('settings');
    expect(nav.focusMessage.value).toBeNull();
    guard.stop();
  });

  it('is dropped by back or forward to a screen other than the chat', async () => {
    nav.go('help');
    await settle();
    nav.focusMessage.value = hit;
    // Back from Help, to the list.
    history.back();
    await settle();
    expect(nav.view.value).toBe('artifacts');
    expect(nav.focusMessage.value).toBeNull();
  });
});
