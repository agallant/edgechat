import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleStop } from '../src/llm/idle';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('stopping the notes worker when idle', () => {
  it('stops a minute after the last job finishes', () => {
    const stop = vi.fn();
    const idle = new IdleStop(60_000, stop);
    idle.start();
    vi.advanceTimersByTime(120_000);
    expect(stop).not.toHaveBeenCalled();
    idle.finish();
    vi.advanceTimersByTime(59_999);
    expect(stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('waits for every job, and starts over when a new one comes in', () => {
    const stop = vi.fn();
    const idle = new IdleStop(1000, stop);
    idle.start();
    idle.start();
    idle.finish();
    vi.advanceTimersByTime(5000);
    expect(stop).not.toHaveBeenCalled();
    idle.finish();
    vi.advanceTimersByTime(600);
    idle.start();
    vi.advanceTimersByTime(5000);
    expect(stop).not.toHaveBeenCalled();
    idle.finish();
    vi.advanceTimersByTime(1000);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('forgets jobs from a worker that crashed', () => {
    const stop = vi.fn();
    const idle = new IdleStop(1000, stop);
    idle.start();
    idle.reset();
    vi.advanceTimersByTime(5000);
    expect(stop).not.toHaveBeenCalled();
    // A job in the next worker counts from zero.
    idle.start();
    idle.finish();
    vi.advanceTimersByTime(1000);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
