import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/chat/store';
import { DEFAULT_TOOLS, route, runTool } from '../src/onebox/router';
import {
  answerTimer,
  clockFormat,
  detectTimer,
  durationWords,
  parseDuration,
  parseStopwatch,
  primeTimerSound,
  stopwatchBaseline,
  stopwatchElapsed,
  stopwatchFormat,
  stopwatchLap,
  stopwatchRebase,
  stopwatchReset,
  stopwatchStart,
  stopwatchToggle,
  timerSoundReady,
} from '../src/onebox/timers';

describe('timers', () => {
  it.each([
    ['set a timer for 5 minutes', 300, undefined],
    ['timer 10 min', 600, undefined],
    ['10 minute timer', 600, undefined],
    ['a 3-minute timer for the eggs', 180, 'the eggs'],
    ['set a timer for 1 hour 30 minutes', 5400, undefined],
    ['timer for 1h30m', 5400, undefined],
    ['countdown 90 seconds', 90, undefined],
    ['start a timer for half an hour', 1800, undefined],
    ['set a timer for an hour called pizza', 3600, 'pizza'],
  ])('%s', (q, seconds, label) => {
    expect(detectTimer(q)).toEqual(label ? { kind: 'timer', seconds, label } : { kind: 'timer', seconds });
  });

  it('leaves the rest alone', () => {
    expect(detectTimer('how do timers work')).toBeNull();
    expect(detectTimer('set a timer')).toBeNull();
    expect(detectTimer('timer for 25 hours')).toBeNull();
    expect(detectTimer('5 minutes in seconds')).toBeNull();
  });

  it('turns long input away before any regex work', () => {
    const long = `timer 5 min${'.'.repeat(40_000)}x`;
    const t0 = performance.now();
    expect(detectTimer(long)).toBeNull();
    primeTimerSound(long);
    expect(performance.now() - t0).toBeLessThan(200);
  });

  it('still reads every timer the router accepts', () => {
    expect(detectTimer(`timer 5 min${'.'.repeat(110)}`)).toEqual({ kind: 'timer', seconds: 300 });
    expect(detectTimer(`timer 5 min${'!'.repeat(40_000)}`)).toEqual({ kind: 'timer', seconds: 300 });
    expect(detectTimer(`please${' '.repeat(110)}timer 5 min`)).toEqual({ kind: 'timer', seconds: 300 });
  });

  it('reports no sound until a tap has opened audio', () => {
    expect(timerSoundReady()).toBe(false);
  });

  it('formats', () => {
    expect(parseDuration('2 hrs and 5 secs')).toBe(7205);
    expect(clockFormat(3900)).toBe('1:05:00');
    expect(clockFormat(42.2)).toBe('0:43');
    expect(clockFormat(-5)).toBe('0:00');
    expect(durationWords(3661)).toBe('1 hour 1 minute 1 second');
  });

  it('answers with a live card that ends at the right time', async () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const r = route('set a timer for 5 minutes', DEFAULT_TOOLS, now);
    if (r?.tool !== 'timer') throw new Error('expected timer');
    const a = await runTool(r, now);
    expect(a.card?.timer).toEqual({ endsAt: now.getTime() + 300_000, seconds: 300 });
    expect(a.card?.headline).toBe('5:00');
    expect(answerTimer({ kind: 'timer', seconds: 60, label: 'tea' }, now).card?.label).toBe('Timer · tea');
    expect(route('5 minutes in seconds', DEFAULT_TOOLS)?.tool).toBe('units');
  });

  it('keeps only a well-formed timer from an imported file', () => {
    const msg = (timer: unknown) => ({ id: 'm', role: 'assistant', content: 'x', createdAt: 1, meta: { card: { label: 'Timer', headline: '5:00', timer } } });
    const out = parseExport({
      app: 'edgechat',
      conversations: [
        { id: 'a', title: 'a', createdAt: 1, updatedAt: 1, messages: [msg({ endsAt: 5, seconds: 300 })] },
        { id: 'b', title: 'b', createdAt: 1, updatedAt: 1, messages: [msg({ endsAt: 'soon', seconds: 300 })] },
      ],
    });
    expect(out[0]?.messages[0]?.meta?.card?.timer).toEqual({ endsAt: 5, seconds: 300 });
    expect(out[1]?.messages[0]?.meta?.card?.timer).toBeUndefined();
  });
});

describe('stopwatch', () => {
  it('is detected by name only', () => {
    for (const s of ['stopwatch', 'Start a stopwatch', 'start stopwatch please', 'stop watch', 'open the stopwatch!']) {
      expect(detectTimer(s), s).toEqual({ kind: 'stopwatch' });
    }
    for (const s of ['what is a stopwatch', 'stopwatch for 5 minutes', 'best stopwatch app']) {
      expect(detectTimer(s), s).toBeNull();
    }
  });

  it('answers with a card that starts now', () => {
    const now = new Date(2026, 0, 1, 9, 30);
    const a = answerTimer({ kind: 'stopwatch' }, now);
    expect(a.card?.label).toBe('Stopwatch');
    expect(a.card?.stopwatch).toEqual({ startedAt: now.getTime() });
    expect(a.card?.timer).toBeUndefined();
  });

  it('pauses, resumes, laps and resets', () => {
    let s = stopwatchStart(1000);
    expect(stopwatchElapsed(s, 3500)).toBe(2500);
    s = stopwatchLap(s, 3500);
    s = stopwatchToggle(s, 4000); // pause at 3 s
    expect(s.since).toBeNull();
    expect(stopwatchElapsed(s, 99_000)).toBe(3000);
    expect(stopwatchLap(s, 99_000)).toBe(s); // no laps while paused
    s = stopwatchToggle(s, 10_000); // resume
    expect(stopwatchElapsed(s, 11_500)).toBe(4500);
    s = stopwatchLap(s, 11_500);
    expect(s.laps).toEqual([2500, 4500]);
    expect(stopwatchReset()).toEqual({ banked: 0, since: null, laps: [] });
  });

  it('never runs backwards when the device clock is set back', () => {
    let s = stopwatchLap(stopwatchStart(1000), 3000);
    s = stopwatchLap(s, 1500); // clock moved back 1.5 s
    expect(s.laps).toEqual([2000, 2000]);
    expect(stopwatchElapsed(s, 1200)).toBe(2000);
    s = stopwatchToggle(s, 1200); // pausing keeps the total too
    expect(s.banked).toBe(2000);
  });

  it('re-anchors when the clock goes back with no laps to hold it', () => {
    let s = stopwatchStart(1000);
    s = stopwatchRebase(s, 6000, 2000); // 5 s counted, then the clock moved back 4 s
    expect(stopwatchElapsed(s, 2000)).toBe(5000);
    expect(stopwatchElapsed(s, 3000)).toBe(6000);
    expect(stopwatchRebase(s, 3000, 3100)).toBe(s); // forward time changes nothing
    const paused = stopwatchToggle(s, 3000);
    expect(stopwatchRebase(paused, 3000, 100)).toBe(paused);
  });

  it('banks the full time when Pause or Lap is tapped right after the clock went back', () => {
    // Last reading at 6 s, the clock jumps back to 2 s, and the tap comes before the next tick.
    const s = stopwatchStart(1000);
    expect(stopwatchToggle(stopwatchRebase(s, 6000, 2000), 2000).banked).toBe(5000);
    expect(stopwatchLap(stopwatchRebase(s, 6000, 2000), 2000).laps).toEqual([5000]);
  });

  it('does not bank a clock rollback twice across two tabs', () => {
    const shared = stopwatchStart(1000);
    // Tab A saw the clock go from 6 s back to 2 s and saved its rebased state.
    const fromA = stopwatchRebase(shared, 6000, 2000);
    // Tab B, whose last reading was 6 s, adopts it and ticks at 2.1 s.
    const last = stopwatchBaseline(shared, fromA, 6000);
    const b = stopwatchRebase(fromA, last, 2100);
    expect(stopwatchElapsed(b, 2100)).toBe(5100);
    // A save from before the rollback keeps B's own reading, so B still banks the time itself.
    const stale = { ...shared, laps: [500] };
    const kept = stopwatchBaseline(shared, stale, 6000);
    expect(stopwatchElapsed(stopwatchRebase(stale, kept, 2100), 2100)).toBe(5000);
  });

  it('formats tenths without running ahead', () => {
    expect(stopwatchFormat(0)).toBe('0:00.0');
    expect(stopwatchFormat(42_399)).toBe('0:42.3');
    expect(stopwatchFormat(725_000)).toBe('12:05.0');
    expect(stopwatchFormat(3_723_450)).toBe('1:02:03.4');
  });

  it('only restores a well-formed saved state', () => {
    const good = { banked: 1200, since: null, laps: [500, 1200] };
    expect(parseStopwatch(JSON.stringify(good))).toEqual(good);
    expect(parseStopwatch(JSON.stringify({ banked: 0, since: 5, laps: [] }))).toEqual({ banked: 0, since: 5, laps: [] });
    for (const bad of [null, '', 'nope', '{}', '{"banked":-1,"since":null,"laps":[]}', '{"banked":0,"since":"x","laps":[]}', '{"banked":0,"since":null,"laps":["1"]}']) {
      expect(parseStopwatch(bad), String(bad)).toBeNull();
    }
  });
});

describe('stopwatch import', () => {
  it('keeps only a well-formed stopwatch from an imported file', () => {
    const msg = (stopwatch: unknown) => ({ id: 'm', role: 'assistant', content: 'x', createdAt: 1, meta: { card: { label: 'Stopwatch', headline: '0:00.0', stopwatch } } });
    const out = parseExport({
      app: 'edgechat',
      conversations: [
        { id: 'a', title: 'a', createdAt: 1, updatedAt: 1, messages: [msg({ startedAt: 1000 })] },
        { id: 'b', title: 'b', createdAt: 1, updatedAt: 1, messages: [msg({ startedAt: -4 })] },
      ],
    });
    expect(out[0]?.messages[0]?.meta?.card?.stopwatch).toEqual({ startedAt: 1000 });
    expect(out[1]?.messages[0]?.meta?.card?.stopwatch).toBeUndefined();
  });
});
