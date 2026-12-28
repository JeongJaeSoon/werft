import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import { unawaited } from "./unawaited.ts";

/**
 * How each API connection request ended: the status, the bytes and why. Sent
 * to the authorizer every few seconds under the id its allow named, so that
 * the request's row is filled in. A batch the API did not take is sent again;
 * filling a row twice changes nothing.
 */

export type EndReason =
  | "done"
  | "echo_cut"
  | "upstream_failed"
  | "client_closed";

/** One allowed request, counted until it ends. */
export type Exchange = {
  sent(bytes: number): void;
  received(bytes: number): void;
  answered(status: number): void;
  /** The first call is the end; later ones change nothing. */
  end(reason: EndReason): void;
};

export type RequestEnds = { open(requestId: string): Exchange };

const INTERVAL_MS = 5_000;
const TIMEOUT_MS = 5_000;
// An end is under 200 characters, so a request stays under the API's 64 KiB.
const PER_REQUEST = 250;
const KEPT_AT_MOST = 20_000;
// The API would answer these the same way however often it is asked.
const DROPPED = new Set([400, 404, 413]);

type Ended = {
  request_id: string;
  status: number | null;
  bytes_sent: number;
  bytes_received: number;
  end_reason: EndReason;
  at: number;
};

export function startRequestEnds(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  intervalMs?: number;
}): RequestEnds & { stop(): Promise<void> } {
  const url = new URL("/egress-request-ends", options.authorizerUrl);
  let waiting: Ended[] = [];
  let sending: Promise<void> | null = null;
  let failing = false;

  const open = (requestId: string): Exchange => {
    const counted = {
      status: null as number | null,
      sent: 0,
      received: 0,
      ended: false,
    };
    return {
      sent(bytes) {
        counted.sent += bytes;
      },
      received(bytes) {
        counted.received += bytes;
      },
      answered(status) {
        counted.status = status;
      },
      end(reason) {
        if (counted.ended) return;
        counted.ended = true;
        waiting.push({
          request_id: requestId,
          status: counted.status,
          bytes_sent: counted.sent,
          bytes_received: counted.received,
          end_reason: reason,
          at: Date.now(),
        });
        if (waiting.length > KEPT_AT_MOST) {
          waiting.shift();
          options.logger.warn("An egress request's end was dropped", {
            kept: KEPT_AT_MOST,
          });
        }
      },
    };
  };

  async function drain(): Promise<void> {
    while (waiting.length > 0) {
      const batch = waiting.slice(0, PER_REQUEST);
      let why: string;
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            ends: batch.map(({ at, ...end }) => ({
              ...end,
              age_ms: Math.max(0, Date.now() - at),
            })),
          }),
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (response.ok || DROPPED.has(response.status)) {
          if (!response.ok) {
            options.logger.warn("Egress request ends dropped", {
              status: response.status,
              ends: batch.length,
            });
          }
          const taken = new Set(batch);
          waiting = waiting.filter((end) => !taken.has(end));
          failing = false;
          continue;
        }
        why = `status ${response.status}`;
      } catch (error) {
        why = messageOf(error);
      }
      if (!failing) {
        options.logger.warn("Egress request ends not taken; sent again", {
          error: why,
        });
      }
      failing = true;
      return;
    }
  }

  const send = () => {
    sending ??= drain().finally(() => {
      sending = null;
    });
    return sending;
  };
  const timer = setInterval(
    () => unawaited(options.logger, "request ends", send),
    options.intervalMs ?? INTERVAL_MS,
  );
  timer.unref();

  return {
    open,
    async stop() {
      clearInterval(timer);
      await sending;
      await send();
      if (waiting.length > 0) {
        options.logger.warn("Egress request ends not sent at stop", {
          ends: waiting.length,
        });
      }
    },
  };
}
