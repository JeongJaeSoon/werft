import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";

/** How many reports go to the control host together; the rest wait in line. */
export const SENT_AT_ONCE = 16;

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;
// The control host would answer these the same way however often it is asked.
const SAME_ON_RESEND = new Set([400, 401, 413]);

/**
 * Sends reports in the order they came, `sentAtOnce` at a time. A report that
 * fails stays in line, back in its place, and the line pauses for the
 * answer's `retry-after` or a doubling pause before sending again. Nothing is
 * dropped for being one too many or for the control host being away; the
 * line lives in memory, a report a few hundred bytes.
 */
export function createReportLine<T>(options: {
  kind: string;
  send: (report: T) => Promise<Response>;
  fieldsOf: (report: T) => Record<string, unknown>;
  logger: ProxyLogger;
  sentAtOnce?: number | undefined;
}): (report: T) => void {
  const sentAtOnce = options.sentAtOnce ?? SENT_AT_ONCE;
  const waiting: Array<{ seq: number; report: T }> = [];
  let nextSeq = 0;
  let sending = 0;
  let paused = false;
  let failedInARow = 0;
  let removed = 0;

  const putBack = (entry: { seq: number; report: T }): void => {
    const at = waiting.findIndex((other) => other.seq > entry.seq);
    waiting.splice(at < 0 ? waiting.length : at, 0, entry);
  };

  const pause = (retryAfter: string | null): void => {
    failedInARow += 1;
    if (paused) return;
    paused = true;
    const asked = retryAfter === null ? Number.NaN : Number(retryAfter) * 1_000;
    const ms = Math.min(
      Number.isFinite(asked) && asked >= 0
        ? asked
        : FIRST_PAUSE_MS * 2 ** (failedInARow - 1),
      LONGEST_PAUSE_MS,
    );
    setTimeout(() => {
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
        if (SAME_ON_RESEND.has(response.status)) {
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
          error: messageOf(error),
          waiting: waiting.length,
        });
        pause(null);
      })
      .finally(() => {
        sending -= 1;
        pump();
      });
  };

  const pump = (): void => {
    while (!paused && sending < sentAtOnce) {
      const entry = waiting.shift();
      if (entry === undefined) return;
      sendOne(entry);
    }
  };

  return (report) => {
    waiting.push({ seq: nextSeq++, report });
    pump();
  };
}
