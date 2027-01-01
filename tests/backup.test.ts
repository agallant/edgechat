import { afterEach, describe, expect, it, vi } from 'vitest';
import { backupAge, backupDue, backupSettings, keepStorage, lastBackup, markBackedUp, restoredSettings, storageKept } from '../src/backup';
import { DEFAULTS, type Settings } from '../src/settings';

const DAY = 86_400_000;
const mine: Settings = { ...DEFAULTS, lastModelId: 'here', preferCpu: true, theme: 'dark', temperature: 0.3 };

afterEach(() => vi.unstubAllGlobals());

describe('settings in a backup', () => {
  it('leaves out what belongs to this device', () => {
    const b = backupSettings(mine);
    expect(b).not.toHaveProperty('lastModelId');
    expect(b).not.toHaveProperty('preferCpu');
    expect(b.theme).toBe('dark');
    expect(b.tools).toEqual(DEFAULTS.tools);
  });

  it('restores checked settings and keeps this device’s model and GPU choice', () => {
    const r = restoredSettings(mine, { ...backupSettings(DEFAULTS), theme: 'light', lastModelId: 'other', preferCpu: false, maxNewTokens: 99999 });
    expect(r).toMatchObject({ theme: 'light', lastModelId: 'here', preferCpu: true, maxNewTokens: 2048, temperature: DEFAULTS.temperature });
  });

  it('keeps current values for what the backup lacks, and ignores junk', () => {
    expect(restoredSettings(mine, { theme: 'light' })).toEqual({ ...mine, theme: 'light' });
    expect(restoredSettings(mine, { theme: 'neon', tools: 'all' })).toEqual({ ...mine, theme: 'system' });
    for (const bad of [undefined, null, 'x', 3, []]) expect(restoredSettings(mine, bad)).toBeUndefined();
  });
});

describe('backup reminder', () => {
  it('says how long ago, by calendar day', () => {
    const now = Date.UTC(2027, 0, 10, 12);
    expect(backupAge(null, now)).toBe('never');
    expect(backupAge(now - 3600_000, now)).toBe('today');
    expect(backupAge(now - DAY, now)).toBe('yesterday');
    expect(backupAge(now - 5 * DAY, now)).toBe('5 days ago');
    expect(backupAge(now + DAY, now)).toBe('today');
  });

  it('counts days by this device’s calendar, across both midnights and a clock change', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const at = (d: string) => new Date(d).getTime();
      // 15:30 local is 23:30 UTC; an hour later is the next UTC day but the same local one.
      expect(backupAge(at('2027-01-10T15:30:00'), at('2027-01-10T16:30:00'))).toBe('today');
      // Past local midnight it's yesterday, though it's the same UTC day.
      expect(backupAge(at('2027-01-10T23:30:00'), at('2027-01-11T00:30:00'))).toBe('yesterday');
      // Clocks go forward on 14 March 2027 there: still two calendar days.
      expect(backupAge(at('2027-03-13T00:30:00'), at('2027-03-15T23:30:00'))).toBe('2 days ago');
      expect(backupAge(at('2027-11-06T23:59:00'), at('2027-11-07T23:59:00'))).toBe('yesterday');
      // The reminder counts the same days: 23:00 to 09:00 fourteen calendar days on is due, though under 14 × 24 hours.
      expect(backupAge(at('2027-01-01T23:00:00'), at('2027-01-15T09:00:00'))).toBe('14 days ago');
      expect(backupDue(at('2027-01-01T23:00:00'), true, at('2027-01-15T09:00:00'))).toBe(true);
      expect(backupDue(at('2027-01-01T23:00:00'), true, at('2027-01-14T23:59:00'))).toBe(false);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it('is due with data and no backup in 14 days', () => {
    const now = Date.UTC(2027, 0, 30);
    expect(backupDue(null, false, now)).toBe(false);
    expect(backupDue(null, true, now)).toBe(true);
    expect(backupDue(now - 13 * DAY, true, now)).toBe(false);
    expect(backupDue(now - 14 * DAY, true, now)).toBe(true);
  });

  it('remembers the last backup, and copes without storage', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    expect(lastBackup()).toBeNull();
    markBackedUp(1234);
    expect(lastBackup()).toBe(1234);
    store.set('edgechat:last-backup', 'junk');
    expect(lastBackup()).toBeNull();
    const denied = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied });
    expect(() => markBackedUp()).not.toThrow();
    expect(lastBackup()).toBeNull();
  });
});

describe('keeping storage', () => {
  it('reports and asks through the storage API', async () => {
    let kept = false;
    const persist = vi.fn(async () => (kept = true));
    vi.stubGlobal('navigator', { storage: { persisted: async () => kept, persist } });
    expect(await storageKept()).toBe(false);
    expect(await keepStorage()).toBe(true);
    expect(await keepStorage()).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('says nothing where the API is missing or fails', async () => {
    vi.stubGlobal('navigator', {});
    expect(await storageKept()).toBeUndefined();
    expect(await keepStorage()).toBeUndefined();
    vi.stubGlobal('navigator', { storage: { persisted: () => Promise.reject(new Error('no')) } });
    expect(await storageKept()).toBeUndefined();
  });
});
