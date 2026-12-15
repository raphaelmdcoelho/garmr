import type { Clock } from "./clock.js";

const MAX_KEYS = 10_000;

// shortcut: counters live in memory, so they reset on restart and aren't shared between processes;
// move them into SQLite if Garmr ever runs as more than one process.
export class FailureLimiter {
  private attempts = new Map<string, number[]>();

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

  /** Counts an attempt. Call it before slow work, so parallel requests can't all slip past the check. */
  record(key: string) {
    this.attempts.set(key, [...this.recent(key), this.now()]);
    if (this.attempts.size > MAX_KEYS) this.shrink();
  }

  /** Takes back the latest attempt, e.g. once it turns out to have succeeded. */
  release(key: string) {
    const recent = this.recent(key);
    recent.pop();
    if (recent.length) this.attempts.set(key, recent);
    else this.attempts.delete(key);
  }

  reset(key: string) {
    this.attempts.delete(key);
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const recent = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length) this.attempts.set(key, recent);
    else this.attempts.delete(key);
    return recent;
  }

  /** Bounds memory: drop expired keys, then the oldest ones if still over the cap. */
  private shrink() {
    for (const key of [...this.attempts.keys()]) this.recent(key);
    for (const key of this.attempts.keys()) {
      if (this.attempts.size <= MAX_KEYS) break;
      this.attempts.delete(key);
    }
  }
}

export const FAIL_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 5;
export const MAX_FAILURES_PER_IP = 20;
