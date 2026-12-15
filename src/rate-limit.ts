import type { Clock } from "./admin.js";

// shortcut: counters live in memory, so they reset on restart and aren't shared between processes;
// move them into SQLite if Garmr ever runs as more than one process.
export class FailureLimiter {
  private failures = new Map<string, number[]>();

  constructor(
    private limit: number,
    private windowMs: number,
    private now: Clock,
  ) {}

  /** Milliseconds until `key` may try again, or 0 if it isn't blocked. */
  blockedFor(key: string): number {
    const recent = this.recent(key);
    return recent.length >= this.limit ? recent[0]! + this.windowMs - this.now() : 0;
  }

  recordFailure(key: string) {
    this.failures.set(key, [...this.recent(key), this.now()]);
  }

  reset(key: string) {
    this.failures.delete(key);
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const recent = (this.failures.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length) this.failures.set(key, recent);
    else this.failures.delete(key);
    return recent;
  }
}

export const FAIL_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 5;
export const MAX_FAILURES_PER_IP = 20;
