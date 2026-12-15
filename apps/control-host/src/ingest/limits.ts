// Byte budgets the listener enforces. Both keep their state in memory and
// forget idle entries, so a long-lived api does not grow with every attempt.

import type { Clock } from "./ports.ts";

const WINDOW_MS = 60_000;

/** Fixed one-minute window of request bytes per attempt. */
export class AttemptRateLimiter {
  private readonly windows = new Map<
    string,
    { startedAt: number; bytes: number }
  >();

  constructor(private readonly clock: Clock) {}

  /**
   * Seconds to wait when the request does not fit; undefined when admitted.
   * `maxBytesPerMinute` is the setting as it stands at this request.
   */
  admit(
    attemptId: string,
    bytes: number,
    maxBytesPerMinute: number,
  ): { retryAfterSec: number } | undefined {
    const now = this.clock.now();
    this.forgetExpired(now);
    let window = this.windows.get(attemptId);
    if (window === undefined || now - window.startedAt >= WINDOW_MS) {
      window = { startedAt: now, bytes: 0 };
      this.windows.set(attemptId, window);
    }
    if (window.bytes + bytes > maxBytesPerMinute) {
      return {
        retryAfterSec: Math.max(
          1,
          Math.ceil((window.startedAt + WINDOW_MS - now) / 1000),
        ),
      };
    }
    window.bytes += bytes;
    return undefined;
  }

  private forgetExpired(now: number): void {
    if (this.windows.size < 1024) return;
    for (const [id, window] of this.windows) {
      if (now - window.startedAt >= WINDOW_MS) this.windows.delete(id);
    }
  }
}

const TRACE_IDLE_MS = 60 * 60_000;
const MAX_TRACKED_TRACES = 10_000;
const MAX_EXHAUSTED_TRACES = 200_000;

/** Bytes forwarded per trace; past the cap a trace loses its content, not its spans. */
export class TraceByteBudget {
  private readonly traces = new Map<
    string,
    { bytes: number; lastSeen: number }
  >();

  constructor(private readonly clock: Clock) {}

  // A trace that used its budget stays remembered after it goes idle, or
  // waiting out the idle time would hand it a fresh budget. Turn trace ids
  // are finite per session, so this set only grows with turns; the bound
  // below is a backstop, oldest first. A raised setting does not reopen one.
  private readonly exhausted = new Set<string>();

  /**
   * Records `bytes` and says whether the trace was already over its cap;
   * `maxBytesPerTrace` is the setting as it stands at this request.
   */
  charge(
    traceId: string,
    bytes: number,
    maxBytesPerTrace: number,
  ): { overBudget: boolean } {
    if (this.exhausted.has(traceId)) return { overBudget: true };
    const now = this.clock.now();
    this.forgetIdle(now);
    const entry = this.traces.get(traceId) ?? { bytes: 0, lastSeen: now };
    const overBudget = entry.bytes >= maxBytesPerTrace;
    entry.bytes += bytes;
    entry.lastSeen = now;
    this.traces.delete(traceId);
    if (entry.bytes >= maxBytesPerTrace) {
      this.exhausted.add(traceId);
      if (this.exhausted.size > MAX_EXHAUSTED_TRACES) {
        const oldest = this.exhausted.values().next().value;
        if (oldest !== undefined) this.exhausted.delete(oldest);
      }
    } else {
      // Re-inserted last, so Map order is least-recently-seen first.
      this.traces.set(traceId, entry);
    }
    return { overBudget };
  }

  private forgetIdle(now: number): void {
    for (const [id, entry] of this.traces) {
      const oldest = now - entry.lastSeen >= TRACE_IDLE_MS;
      if (!oldest && this.traces.size < MAX_TRACKED_TRACES) return;
      this.traces.delete(id);
    }
  }
}
