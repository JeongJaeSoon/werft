import type { ProxyLogger } from "./logger.ts";

/** How many reports go to the control host together; the rest wait in line. */
export const SENT_AT_ONCE = 16;

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;
// The control host would answer these the same way however often it is asked.
const SAME_ON_RESEND = new Set([400, 401, 413]);

/**
 * Sends reports in the order they came, `sentAtOnce` at a time. A report that
 * fails stays in line, back in its place, and the line pauses, doubling from
 * a second or longer if the answer's `retry-after` asks, before sending
 * again. Nothing is dropped for the control host being away, nor for being
 * one too many unless `maxWaiting` says how many may wait; the line lives in
 * memory, a report a few hundred bytes.
 */
export function createReportLine<T>(options: {
  kind: string;
  send: (report: T) => Promise<Response>;
  fieldsOf: (report: T) => Record<string, unknown>;
  logger: ProxyLogger;
  sentAtOnce?: number | undefined;
  /** A new report past this many waiting is dropped, and `onDropped` told. */
  maxWaiting?: number;
  onDropped?: () => void;
  /** Further statuses that asking again would not change. */
  dropOn?: readonly number[];
  /** Ends a pause after `ms`; tests hand in their own so no other timer mixes in. */
  wait?: ((end: () => void, ms: number) => void) | undefined;
}): ((report: T) => void) & {
  /**
   * Resolves once nothing is being sent, whether all went or the line pauses,
   * and at the latest after `withinMs`.
   */
  settled(withinMs?: number): Promise<void>;
  /** Sends no more of the line, and logs how many it drops. */
  stop(): void;
} {
  const refusedForGood = new Set([
    ...SAME_ON_RESEND,
    ...(options.dropOn ?? []),
  ]);
  let settling: Array<() => void> = [];
  const sentAtOnce = options.sentAtOnce ?? SENT_AT_ONCE;
  const wait = options.wait ?? ((end, ms) => void setTimeout(end, ms));
  const waiting: Array<{ seq: number; report: T }> = [];
  let nextSeq = 0;
  let sending = 0;
  let paused = false;
  let stopped = false;
  let failedInARow = 0;
  let removed = 0;

  const putBack = (entry: { seq: number; report: T }): void => {
    const at = waiting.findIndex((other) => other.seq > entry.seq);
    waiting.splice(at < 0 ? waiting.length : at, 0, entry);
  };

  // Reports that fail while the line already pauses failed in the same round
  // and count once. `retry-after` can lengthen the pause, never shorten it
  // below the doubling one: a `0` or empty value would resend at once.
  const pause = (retryAfter: string | null): void => {
    if (paused) return;
    paused = true;
    failedInARow += 1;
    const backoff = FIRST_PAUSE_MS * 2 ** (failedInARow - 1);
    const asked = Number(retryAfter) * 1_000;
    const ms = Math.min(asked > backoff ? asked : backoff, LONGEST_PAUSE_MS);
    wait(() => {
      paused = false;
      pump();
    }, ms);
  };

  const sendOne = (entry: { seq: number; report: T }): void => {
    const fields = { kind: options.kind, ...options.fieldsOf(entry.report) };
    sending += 1;
    options
      .send(entry.report)
      .then(async (response) => {
        await response.body?.cancel();
        if (response.ok) {
          failedInARow = 0;
          return;
        }
        if (refusedForGood.has(response.status)) {
          removed += 1;
          options.logger.warn("Report refused, removed from line", {
            ...fields,
            status: response.status,
            removed,
          });
          return;
        }
        putBack(entry);
        options.logger.warn("Report not taken, kept in line", {
          ...fields,
          status: response.status,
          waiting: waiting.length,
        });
        pause(response.headers.get("retry-after"));
      })
      .catch((error: unknown) => {
        putBack(entry);
        options.logger.warn("Report failed, kept in line", {
          ...fields,
          error,
          waiting: waiting.length,
        });
        pause(null);
      })
      .finally(() => {
        sending -= 1;
        pump();
        if (sending > 0) return;
        for (const resolve of settling) resolve();
        settling = [];
      });
  };

  const pump = (): void => {
    while (!paused && !stopped && sending < sentAtOnce) {
      const entry = waiting.shift();
      if (entry === undefined) return;
      sendOne(entry);
    }
  };

  const settled = async (withinMs?: number): Promise<void> => {
    if (sending === 0) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    settling.push(resolve);
    const late =
      withinMs === undefined ? undefined : setTimeout(resolve, withinMs);
    await promise;
    clearTimeout(late);
  };

  const add = (report: T): void => {
    if (waiting.length >= (options.maxWaiting ?? Number.POSITIVE_INFINITY)) {
      options.onDropped?.();
      return;
    }
    waiting.push({ seq: nextSeq++, report });
    pump();
  };
  // The line lives in memory: what is still in it when the proxy exits is
  // lost, so the count is said once.
  const stop = (): void => {
    stopped = true;
    if (waiting.length === 0 && sending === 0) return;
    options.logger.warn("Reports left in line at shutdown", {
      kind: options.kind,
      waiting: waiting.length,
      sending,
      dropped: waiting.length + sending,
    });
  };
  return Object.assign(add, { settled, stop });
}
