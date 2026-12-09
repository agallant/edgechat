import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS } from '../src/onebox/router';
import { DEFAULTS, parseSettings } from '../src/settings';
import { lookupMode, MODE_CHOICES, modePatch, usesOffline, type LookupMode } from '../src/zim/mode';

const s = (offlineLookups: boolean, wikipedia: boolean) => ({ offlineLookups, tools: { ...DEFAULT_TOOLS, wikipedia } });

describe('where factual questions are looked up', () => {
  it('reads the two switches as one choice', () => {
    expect(lookupMode(s(true, true), true)).toBe('offline-first');
    expect(lookupMode(s(true, false), true)).toBe('offline');
    expect(lookupMode(s(false, true), true)).toBe('wikipedia');
    expect(lookupMode(s(false, false), true)).toBe('off');
  });

  it('ignores the offline switch with no collection on the device', () => {
    expect(lookupMode(s(true, true), false)).toBe('wikipedia');
    expect(lookupMode(s(true, false), false)).toBe('off');
    expect(usesOffline(s(true, true), false)).toBe(false);
  });

  it('sets the switches for each choice, and reads them back the same', () => {
    for (const { mode } of MODE_CHOICES) {
      const patched = modePatch(mode, s(true, true));
      expect(lookupMode(patched, true)).toBe<LookupMode>(mode);
      expect(usesOffline(patched, true)).toBe(mode === 'offline-first' || mode === 'offline');
    }
  });

  it('leaves the other smart answers alone', () => {
    const before = { offlineLookups: true, tools: { ...DEFAULT_TOOLS, weather: false } };
    expect(modePatch('offline', before).tools.weather).toBe(false);
  });

  it('looks offline by default, and keeps the choice across a reload', () => {
    expect(DEFAULTS.offlineLookups).toBe(true);
    expect(parseSettings('{}').offlineLookups).toBe(true);
    expect(parseSettings('{"offlineLookups":false}').offlineLookups).toBe(false);
    expect(parseSettings('{"offlineLookups":"no"}').offlineLookups).toBe(true);
  });
});
