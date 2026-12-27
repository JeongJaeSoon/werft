// The byte budget the listener enforces. It keeps its state in memory and
// forgets idle entries, so a long-lived api does not grow with every attempt.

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
