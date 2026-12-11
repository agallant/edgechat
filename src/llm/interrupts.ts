/**
 * Which generation an interrupt reaches. The worker runs one generation at a time, so a request
 * naming a queued id marks it to be skipped, and only a request naming the running id stops the
 * running one. An interrupt that arrives late (its generation already finished and the next one
 * started) must not stop that next one.
 */
export class Interrupts {
  private running: string | null = null;
  private readonly cancelled = new Set<string>();

  constructor(private readonly stop: () => void) {}

  /** An interrupt request for these ids. */
  request(ids: readonly string[]): void {
    for (const id of ids) {
      if (id === this.running) this.stop();
      else this.cancelled.add(id);
    }
  }

  /** Called as a generation is about to run; false if it was stopped while it waited. */
  start(id: string): boolean {
    if (this.cancelled.delete(id)) return false;
    this.running = id;
    return true;
  }

  /** Called once a generation has finished, however it ended. */
  finish(id: string): void {
    if (this.running === id) this.running = null;
    this.cancelled.delete(id);
  }
}
