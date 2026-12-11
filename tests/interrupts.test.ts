import { describe, expect, it, vi } from 'vitest';
import { Interrupts } from '../src/llm/interrupts';

describe('Interrupts', () => {
  it('stops the running generation only when the request names it', () => {
    const stop = vi.fn();
    const i = new Interrupts(stop);
    expect(i.start('chat')).toBe(true);
    i.request(['suggestion']);
    expect(stop).not.toHaveBeenCalled();
    i.request(['chat']);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("doesn't stop the next generation when a late interrupt arrives", () => {
    const stop = vi.fn();
    const i = new Interrupts(stop);
    // The suggestion finishes, the queued chat reply starts, then the suggestion's Stop lands.
    expect(i.start('suggestion')).toBe(true);
    i.finish('suggestion');
    expect(i.start('chat')).toBe(true);
    i.request(['suggestion']);
    expect(stop).not.toHaveBeenCalled();
  });

  it('skips a queued generation that was stopped while it waited', () => {
    const stop = vi.fn();
    const i = new Interrupts(stop);
    i.start('first');
    i.request(['second']);
    i.finish('first');
    expect(i.start('second')).toBe(false);
    expect(stop).not.toHaveBeenCalled();
  });

  it('stops everything pending when every id is named', () => {
    const stop = vi.fn();
    const i = new Interrupts(stop);
    i.start('a');
    i.request(['a', 'b']);
    expect(stop).toHaveBeenCalledTimes(1);
    i.finish('a');
    expect(i.start('b')).toBe(false);
  });
});
