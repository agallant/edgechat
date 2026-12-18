/**
 * Timers as live cards: "set a timer for 5 minutes", "10 min timer", "countdown 90 seconds".
 * The card counts down in the chat, keeps going across a reload (it stores when it ends), and
 * beeps when it's done if the page is open.
 */
import type { ToolAnswer } from './types';

export interface TimerIntent {
  kind: 'timer';
  seconds: number;
  label?: string;
}

const UNIT = String.raw`(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)`;
const PART = String.raw`(\d+(?:\.\d+)?)[\s-]*${UNIT}`;
const DURATION = String.raw`(?:an? (?:hour|minute)|half an hour|${PART}(?:\s*(?:and\s+)?${PART})?(?:\s*(?:and\s+)?${PART})?)`;
export const MAX_TIMER_SECONDS = 24 * 3600;

export function detectTimer(message: string): TimerIntent | null {
  // Strip trailing punctuation with a scan: /[?!.]+$/ backtracks quadratically on long runs.
  const raw = message.trim();
  let end = raw.length;
  while (end > 0 && '?!.'.includes(raw[end - 1] ?? '')) end--;
  if (end > 120) return null;
  const s = raw
    .slice(0, end)
    .toLowerCase()
    .replace(/^(?:(?:please|can you|could you|hey)\s+)+/, '');
  if (s.length > 80) return null;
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

// ---- Sound ----

let audio: AudioContext | null = null;

/**
 * Browsers only let a page make sound after a tap or key press, so the sending gesture opens the
 * audio here when the message is a timer, and the beep can play when it ends.
 */
export function primeTimerSound(message: string): void {
  if (detectTimer(message)) armTimerSound();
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
