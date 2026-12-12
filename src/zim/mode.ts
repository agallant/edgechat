/**
 * Where factual questions are looked up, once there's an offline collection: collections first
 * and then live Wikipedia, collections only (nothing leaves the device), Wikipedia only, or
 * neither. Stored as two switches, so Settings' Wikipedia switch keeps meaning what it says.
 */
import type { Settings } from '../settings';

export type LookupMode = 'offline-first' | 'offline' | 'wikipedia' | 'off';

type Switches = Pick<Settings, 'offlineLookups' | 'tools'>;

export function lookupMode(s: Switches, hasCollections: boolean): LookupMode {
  const offline = hasCollections && s.offlineLookups;
  const live = s.tools.wikipedia;
  return offline ? (live ? 'offline-first' : 'offline') : live ? 'wikipedia' : 'off';
}

/** Whether offline collections are searched, given the settings and what's on the device. */
export function usesOffline(s: Switches, hasCollections: boolean): boolean {
  const m = lookupMode(s, hasCollections);
  return m === 'offline-first' || m === 'offline';
}

/** The settings change for choosing `mode`. */
export function modePatch(mode: LookupMode, s: Switches): Switches {
  return {
    offlineLookups: mode === 'offline-first' || mode === 'offline',
    tools: { ...s.tools, wikipedia: mode === 'offline-first' || mode === 'wikipedia' },
  };
}

export const MODE_CHOICES: { mode: LookupMode; label: string; hint: string }[] = [
  { mode: 'offline-first', label: 'Offline first, then Wikipedia', hint: 'Live Wikipedia is asked only when your collections have nothing.' },
  { mode: 'offline', label: 'Offline collections only', hint: 'Factual questions never fall back to Wikipedia: only your collections are searched. Other tools, like weather, still go online when they’re on.' },
  { mode: 'wikipedia', label: 'Live Wikipedia only', hint: 'Your collections stay on the device but aren’t searched.' },
  { mode: 'off', label: 'Don’t look things up', hint: 'The model answers from what it knows, which may be out of date or wrong.' },
];
