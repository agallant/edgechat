/**
 * Timers as live cards: "set a timer for 5 minutes", "10 min timer", "countdown 90 seconds".
 * The card counts down in the chat, keeps going across a reload (it stores when it ends), and
 * beeps when it's done if the page is open. "Stopwatch" starts one that counts up, with pause
 * and laps.
 */
import type { ToolAnswer } from './types';

export type TimerIntent = { kind: 'timer'; seconds: number; label?: string } | { kind: 'stopwatch' };

const UNIT = String.raw`(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)`;
const PART = String.raw`(\d+(?:\.\d+)?)[\s-]*${UNIT}`;
const DURATION = String.raw`(?:an? (?:hour|minute)|half an hour|${PART}(?:\s*(?:and\s+)?${PART})?(?:\s*(?:and\s+)?${PART})?)`;
export const MAX_TIMER_SECONDS = 24 * 3600;

export function detectTimer(message: string): TimerIntent | null {
  // Strip trailing punctuation with a scan: /[?!.]+$/ backtracks quadratically on long runs.
  const raw = message.trim();
  let end = raw.length;
  while (end > 0 && '?!.'.includes(raw[end - 1] ?? '')) end--;
  // The router takes messages up to 300 characters; anything longer is not a timer request.
  if (end > 300) return null;
  const s = raw
    .slice(0, end)
    .toLowerCase()
    .replace(/^(?:(?:please|can you|could you|hey)\s+)+/, '');
  if (s.length > 80) return null;
  if (/^(?:(?:start|open|begin|new) )?(?:a |the )?stop ?watch(?: please)?$/.test(s)) return { kind: 'stopwatch' };
  let m = new RegExp(String.raw`^(?:set |start |make |create )?(?:a |an )?(?:timer|countdown)(?: for| of)? (${DURATION})(?: (?:for|called|named) (?<label>.+))?$`).exec(s);
  m ??= new RegExp(String.raw`^(?:set |start )?(?:a |an )?(${DURATION})[- ](?:timer|countdown)(?: (?:for|called|named) (?<label>.+))?$`).exec(s);
  m ??= new RegExp(String.raw`^(?:count ?down|time me)(?: for| from)? (${DURATION})$`).exec(s);
  if (!m) return null;
  const seconds = parseDuration(m[1] ?? '');
  if (seconds === null || seconds < 1 || seconds > MAX_TIMER_SECONDS) return null;
  const label = m.groups?.label?.trim();
  return label ? { kind: 'timer', seconds, label: label.slice(0, 40) } : { kind: 'timer', seconds };
}

export function parseDuration(text: string): number | null {
  const t = text.trim();
  if (/^an? hour$/.test(t)) return 3600;
  if (/^an? minute$/.test(t)) return 60;
  if (t === 'half an hour') return 1800;
  let total = 0;
  let found = false;
  for (const p of t.matchAll(new RegExp(PART, 'g'))) {
    const n = Number(p[1]);
    const u = p[2] ?? '';
    total += n * (u.startsWith('h') ? 3600 : u.startsWith('m') ? 60 : 1);
    found = true;
  }
  return found ? Math.round(total) : null;
}

/** "1:05:00", "5:00", "0:42". */
export function clockFormat(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

export function durationWords(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts = [h && `${h} hour${h === 1 ? '' : 's'}`, m && `${m} minute${m === 1 ? '' : 's'}`, s && `${s} second${s === 1 ? '' : 's'}`].filter(Boolean);
  return parts.join(' ');
}

export function answerTimer(intent: TimerIntent, now = new Date()): ToolAnswer {
  if (intent.kind === 'stopwatch') {
    const at = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return {
      tool: 'timer',
      markdown: `Stopwatch started at ${at}.`,
      card: { label: 'Stopwatch', lead: `Started at ${at}`, headline: '0:00.0', stopwatch: { startedAt: now.getTime() } },
    };
  }
  const endsAt = now.getTime() + intent.seconds * 1000;
  const words = durationWords(intent.seconds);
  const at = new Date(endsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return {
    tool: 'timer',
    markdown: `Timer${intent.label ? ` for ${intent.label}` : ''}: ${words}, until ${at}.`,
    card: {
      label: intent.label ? `Timer · ${intent.label}` : 'Timer',
      headline: clockFormat(intent.seconds),
      sub: `${words} · ends at ${at}`,
      timer: { endsAt, seconds: intent.seconds },
    },
  };
}

// ---- Stopwatch ----

/**
 * Where a stopwatch is: time banked from earlier runs, when the current run began (null while
 * paused), and the total at each lap. Kept per card on the device, so it survives a reload.
 */
export interface StopwatchState {
  banked: number;
  since: number | null;
  laps: number[];
  /** How many times the run was re-anchored after the device clock went back; lets tabs tell. */
  epoch?: number;
}

export const MAX_LAPS = 99;

export function stopwatchStart(startedAt: number): StopwatchState {
  return { banked: 0, since: startedAt, laps: [] };
}

/**
 * Wall-clock time, so a stopwatch keeps counting across a reload. If the device clock is set back,
 * the total holds at the last lap rather than going backwards, so splits are never negative.
 */
export function stopwatchElapsed(s: StopwatchState, now: number): number {
  const run = s.banked + (s.since === null ? 0 : Math.max(0, now - s.since));
  return Math.max(run, s.laps[s.laps.length - 1] ?? 0);
}

/**
 * The device clock went back from `before` to `now` while running: bank what had been counted
 * and carry on from `now`, so the display never drops.
 */
export function stopwatchRebase(s: StopwatchState, before: number, now: number): StopwatchState {
  if (s.since === null || now >= before) return s;
  return { ...s, banked: stopwatchElapsed(s, before), since: now, epoch: (s.epoch ?? 0) + 1 };
}

/**
 * Takes on `next`, saved by another tab, given this tab's state `prev` and its last clock reading
 * `last`. Returns the state to show and the reading to compare the next one against.
 *
 * - The other tab re-anchored the run (a resume, or a re-anchor after the clock went back, which
 *   bumps `epoch`): its anchor is the baseline, so time it already banked isn't banked again.
 *
 * Either way the state returned may be re-anchored here, and is then new: the caller saves it.
 * - Otherwise (a lap, or a save from before the clock went back): re-anchor against this tab's own
 *   reading, so a clock set back that only this tab has seen is still banked.
 */
export function stopwatchAdopt(
  prev: StopwatchState,
  next: StopwatchState,
  last: number,
  now: number,
): { state: StopwatchState; last: number } {
  if (next.since === null) return { state: next, last: now };
  // Re-anchored by the other tab: its anchor is the baseline. Rebasing against it at once banks a
  // clock that is already behind it, and from then on this tab's own readings carry on.
  const reanchored = next.since !== prev.since || (next.epoch ?? 0) !== (prev.epoch ?? 0);
  return { state: stopwatchRebase(next, reanchored ? next.since : last, now), last: now };
}

/** Pause a running stopwatch, or carry on with a paused one. */
export function stopwatchToggle(s: StopwatchState, now: number): StopwatchState {
  return s.since === null ? { ...s, since: now } : { ...s, banked: stopwatchElapsed(s, now), since: null };
}

export function stopwatchLap(s: StopwatchState, now: number): StopwatchState {
  if (s.since === null || s.laps.length >= MAX_LAPS) return s;
  return { ...s, laps: [...s.laps, stopwatchElapsed(s, now)] };
}

export function stopwatchReset(): StopwatchState {
  return { banked: 0, since: null, laps: [] };
}

/** Accepts only a well-formed saved state; anything else is treated as missing. */
export function parseStopwatch(raw: string | null): StopwatchState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StopwatchState>;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
    if (!ok(v.banked) || !(v.since === null || ok(v.since)) || !Array.isArray(v.laps) || !v.laps.every(ok)) return null;
    const state: StopwatchState = { banked: v.banked, since: v.since, laps: v.laps.slice(0, MAX_LAPS) };
    if (ok(v.epoch) && v.epoch > 0) state.epoch = Math.floor(v.epoch);
    return state;
  } catch {
    return null;
  }
}

/** "0:42.3", "12:05.0", "1:02:03.4": tenths, truncated so the display never runs ahead. */
export function stopwatchFormat(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const total = Math.floor(tenths / 10);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}.${tenths % 10}`;
}

// ---- Sound ----

let audio: AudioContext | null = null;

/**
 * Browsers only let a page make sound after a tap or key press, so the sending gesture opens the
 * audio here when the message is a timer, and the beep can play when it ends.
 */
export function primeTimerSound(message: string): void {
  if (detectTimer(message)?.kind === 'timer') armTimerSound();
}

/** Whether a timer ending now could beep. */
export function timerSoundReady(): boolean {
  return audio?.state === 'running';
}

/**
 * Opens the audio from a tap. A timer restored after a reload has no sending gesture to borrow,
 * so its card offers a button that calls this.
 */
export function armTimerSound(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    void audio.resume().catch(() => undefined);
  } catch {
    // No sound: the card still says it's done.
  }
}

/** Three short beeps, and a vibration where the device has one. */
export function ring(): void {
  try {
    navigator.vibrate?.([200, 100, 200, 100, 200]);
  } catch {
    // Not supported.
  }
  const ctx = audio;
  if (!ctx || ctx.state !== 'running') return;
  for (let i = 0; i < 3; i++) {
    const t = ctx.currentTime + i * 0.35;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  }
}
