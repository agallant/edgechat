import { vi } from 'vitest';

/** A minimal browser history (a stack of entries with state and hash), stubbed as globals. */
export function fakeHistory(start: { state: unknown; hash: string }[] = [{ state: null, hash: '' }]) {
  const entries = [...start];
  const listeners: (() => void)[] = [];
  const h = { entries, listeners, at: entries.length - 1 };
  const location = {
    get hash() {
      return entries[h.at]?.hash ?? '';
    },
    pathname: '/',
    search: '',
  };
  const history = {
    get state() {
      return entries[h.at]?.state ?? null;
    },
    pushState(state: unknown, _t: string, url: string) {
      entries.splice(h.at + 1, entries.length, { state, hash: url.startsWith('#') ? url : '' });
      h.at++;
    },
    replaceState(state: unknown, _t: string, url: string) {
      entries[h.at] = { state, hash: url.startsWith('#') ? url : '' };
    },
    go(n: number) {
      // Like a browser: a step outside the stack does nothing.
      const to = h.at + n;
      if (n === 0 || to < 0 || to >= entries.length) return;
      h.at = to;
      listeners.forEach((l) => l());
    },
    back() {
      this.go(-1);
    },
  };
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', history);
  vi.stubGlobal('window', { addEventListener: (_: string, l: () => void) => listeners.push(l) });
  return h;
}

export const settle = () => new Promise((r) => setTimeout(r, 0));
