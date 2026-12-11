/**
 * Calls `stop` once nothing has been asked of something for `ms`. Used to end the notes
 * search worker between searches, so its runtime and model don't sit in memory beside the chat
 * model: a browser tab that holds too much is closed without warning on phones and tablets.
 */
export class IdleStop {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = 0;
  private readonly ms: number;
  private readonly stop: () => void;

  constructor(ms: number, stop: () => void) {
    this.ms = ms;
    this.stop = stop;
  }

  /** A job started: no stopping until it and every other one has finished. */
  start(): void {
    this.active++;
    this.cancel();
  }

  /** A job finished (or failed): the countdown starts once none is left. */
  finish(): void {
    this.active = Math.max(0, this.active - 1);
    if (this.active || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.active) this.stop();
    }, this.ms);
  }

  /** Forget every job, say because the worker they ran in is gone. */
  reset(): void {
    this.active = 0;
    this.cancel();
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
