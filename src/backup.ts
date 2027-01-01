/**
 * The parts of a backup beyond chats, notes and artifacts: settings, when the last backup was
 * made, and whether the browser has agreed to keep this site's data. The pure parts are tested
 * without a browser.
 */
import { parseSettings, type Settings } from './settings';

/** Settings as a backup holds them: without the model and GPU choices, which belong to this device. */
export type BackupSettings = Omit<Settings, 'lastModelId' | 'preferCpu'>;

export function backupSettings(s: Settings): BackupSettings {
  const rest: Partial<Settings> = { ...s };
  delete rest.lastModelId;
  delete rest.preferCpu;
  return rest as BackupSettings;
}

/**
 * Settings restored from a backup's `settings` field, checked the same way as stored ones. This
 * device's model and GPU choices are kept. Returns undefined when the field isn't settings.
 */
export function restoredSettings(current: Settings, raw: unknown): Settings | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rest: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  delete rest.lastModelId;
  delete rest.preferCpu;
  const merged = parseSettings(JSON.stringify({ ...current, ...rest }));
  return { ...merged, lastModelId: current.lastModelId, preferCpu: current.preferCpu };
}

const LAST_KEY = 'edgechat:last-backup';
const DAY = 86_400_000;
/** After this long without a backup, Settings suggests one. */
export const REMIND_AFTER_DAYS = 14;

/** When the last backup was exported from this browser, or null. */
export function lastBackup(): number | null {
  try {
    const v = Number(localStorage.getItem(LAST_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function markBackedUp(now = Date.now()): void {
  try {
    localStorage.setItem(LAST_KEY, String(now));
  } catch {
    // Storage full or private mode: the reminder just can't tell.
  }
}

/** The local calendar day a time falls on, as a day count: whole days apart whatever the clock changes in between. */
function localDay(t: number): number {
  const d = new Date(t);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
}

/** How long ago a backup was made, by this device's calendar: "today", "yesterday", "5 days ago", or "never". */
export function backupAge(last: number | null, now = Date.now()): string {
  if (last === null) return 'never';
  const days = Math.max(0, localDay(now) - localDay(last));
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

/** Whether to suggest a backup: there's something to lose, and none was made in the last 14 calendar days (as backupAge counts them). */
export function backupDue(last: number | null, hasData: boolean, now = Date.now()): boolean {
  return hasData && (last === null || localDay(now) - localDay(last) >= REMIND_AFTER_DAYS);
}

/** Whether the browser keeps this site's data when space runs low: true, false, or undefined if it can't say. */
export async function storageKept(): Promise<boolean | undefined> {
  try {
    return (await navigator.storage?.persisted?.()) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Ask the browser to keep this site's data. Some browsers ask the user; others decide alone. */
export async function keepStorage(): Promise<boolean | undefined> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? undefined;
  } catch {
    return undefined;
  }
}
