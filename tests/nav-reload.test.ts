import { describe, expect, it } from 'vitest';
import { fakeHistory, settle } from './fake-history';

describe('navigation after a reload', () => {
  it('puts an open document back when leaving it with Back is refused', async () => {
    // A document opened from the list, then the page reloaded.
    fakeHistory([
      { state: null, hash: '' },
      { state: { edgechatBack: 1 }, hash: '#artifacts' },
      { state: { edgechatBack: 2, edgechatArtifact: true }, hash: '#artifacts/a' },
    ]);
    const nav = await import('../src/ui/nav');
    expect(nav.openArtifactId.value).toBe('a');
    const stop = nav.setLeaveGuard(() => Promise.resolve(false));
    history.back();
    await settle();
    expect(nav.openArtifactId.value).toBe('a');
    expect(location.hash).toBe('#artifacts/a');
    stop();
  });
});
