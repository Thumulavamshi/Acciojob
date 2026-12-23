import { sleep } from './clock.js';

export type Priority = 'high' | 'low';
interface Waiter { resolve: () => void; priority: Priority; cancelled?: (() => boolean) | undefined }

/**
 * Sliding-window limiter: never more than `limit` starts in any `windowMs`.
 * A sliding window (rather than a refilling bucket) matters here because a
 * bucket permits limit+burst requests across a window boundary, which the
 * server counts as an overrun.
 *
 * Two priorities share one budget: a customer waiting for a reply ("high")
 * jumps ahead of background polling ("low"), and low-priority work may only use
 * the budget down to `reserve`, so polling can't starve live conversations.
 */
export class RateLimiter {
  private starts: number[] = [];
  private queue: Waiter[] = [];
  private pumping = false;
  private blockedUntil = 0;

  constructor(
    readonly limit: number,
    readonly windowMs = 60_000,
    readonly reserve = 0,
    private now: () => number = Date.now,
    private wait: (ms: number) => Promise<void> = sleep,
  ) {}

  /** `cancelled` lets a caller that gave up leave the queue without spending budget. */
  acquire(priority: Priority = 'high', cancelled?: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const w: Waiter = { resolve, priority, cancelled };
      if (priority === 'high') {
        const i = this.queue.findIndex((q) => q.priority === 'low');
        if (i === -1) this.queue.push(w); else this.queue.splice(i, 0, w);
      } else this.queue.push(w);
      void this.pump();
    });
  }

  /** Honour a server-sent Retry-After: nobody starts until it elapses. */
  pause(ms: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, this.now() + ms);
  }

  get pending(): number { return this.queue.length; }

  available(): number {
    this.trim();
    return this.now() < this.blockedUntil ? 0 : this.limit - this.starts.length;
  }

  private trim(): void {
    const cutoff = this.now() - this.windowMs;
    while (this.starts.length && this.starts[0]! <= cutoff) this.starts.shift();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length) {
        if (this.queue[0]!.cancelled?.()) { this.queue.shift(); continue; }
        const t = this.now();
        if (t < this.blockedUntil) { await this.wait(Math.min(this.blockedUntil - t, 250)); continue; }
        this.trim();
        const head = this.queue[0]!;
        const cap = head.priority === 'high' ? this.limit : Math.max(1, this.limit - this.reserve);
        if (this.starts.length < cap) {
          this.queue.shift();
          this.starts.push(t);
          head.resolve();
          continue;
        }
        // Wake in short steps so a high-priority arrival isn't stuck behind a low one's wait.
        await this.wait(Math.min(Math.max(1, this.starts[0]! + this.windowMs - t + 1), 250));
      }
    } finally { this.pumping = false; }
  }
}
