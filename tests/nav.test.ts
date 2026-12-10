import { beforeAll, describe, expect, it, vi } from 'vitest';

/** A minimal browser history: a stack of entries with state and hash. */
const entries: { state: unknown; hash: string }[] = [{ state: null, hash: '' }];
let at = 0;
const location = {
  get hash() {
    return entries[at]?.hash ?? '';
  },
  pathname: '/',
  search: '',
};
const history = {
  get state() {
    return entries[at]?.state ?? null;
  },
  pushState(state: unknown, _t: string, url: string) {
    entries.splice(at + 1, entries.length, { state, hash: url.startsWith('#') ? url : '' });
    at++;
  },
  replaceState(state: unknown, _t: string, url: string) {
    entries[at] = { state, hash: url.startsWith('#') ? url : '' };
  },
  go(n: number) {
    at = Math.max(0, Math.min(entries.length - 1, at + n));
    listeners.forEach((l) => l());
  },
  back() {
    this.go(-1);
  },
};
const listeners: (() => void)[] = [];

let nav: typeof import('../src/ui/nav');
beforeAll(async () => {
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', history);
  vi.stubGlobal('window', { addEventListener: (_: string, l: () => void) => listeners.push(l) });
  nav = await import('../src/ui/nav');
});

describe('navigation', () => {
  it('returns to the chat in one step back, whatever was opened between', () => {
    nav.go('artifacts');
    nav.openArtifact('a');
    // A copy replaces the open document, so Back still leads to the list.
    nav.openArtifact('b');
    expect(entries).toHaveLength(3);
    nav.closeArtifact();
    expect(location.hash).toBe('#artifacts');
    nav.openArtifact('c');
    nav.go('settings');
    nav.go('chat');
    expect(at).toBe(0);
    expect(location.hash).toBe('');
    expect(nav.view.value).toBe('chat');
  });
});
