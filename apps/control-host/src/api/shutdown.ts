import { apiErrorResponseSchema } from "@werft-ai/contracts";
import { retryableOf } from "@werft-ai/contracts/errors";
import type { StructuredLogger } from "@werft-ai/observability";
import type { ListenerFetch } from "./ambiguous-path.ts";
import { REQUEST_DEADLINE_MS } from "./deadline.ts";
import type { ReadinessProbe } from "./readiness.ts";

// Past the request deadline, so every /v1 request that is still running gets
// to answer (its own 503 at the deadline at worst) before connections are
// cut. SSE streams never finish on their own, so they end on `stopWaiting`
// with the long polls instead of holding the drain to this bound; the client
// reconnects with Last-Event-ID.
export const SHUTDOWN_DRAIN_MS = REQUEST_DEADLINE_MS + 5_000;
// Cutting connections and closing the pools after the drain. A handler cut
// mid-query still holds its client until the query returns (up to the pool's
// 20s read timeout), and pool.end() waits for it; past this the process exits
// with those closes unfinished rather than be SIGKILLed mid-log.
export const SHUTDOWN_CLOSE_MS = 5_000;
// Between withdrawing readiness and closing the listeners. Workers beat every
// 2s, so each one beats at least once in this window, and the answer it gets
// carries the long restart lease (see RESTART_LEASE_TTL_MS in the worker
// gateway). A load balancer reading readiness also drops the api here.
export const SHUTDOWN_FAREWELL_MS = 3_000;
// The process's stop grace (compose stop_grace_period) must stay above
// SHUTDOWN_FAREWELL_MS + SHUTDOWN_DRAIN_MS + SHUTDOWN_CLOSE_MS.

/** What `Bun.serve` returns, as far as shutdown needs it. */
export interface Listener {
  // Without `true` it stops accepting and resolves once in-flight requests
  // have finished; with it, it also closes the connections still open.
  stop(closeActiveConnections?: boolean): Promise<void>;
  readonly pendingRequests: number;
}

export interface Resource {
  readonly name: string;
  close(): Promise<void>;
}

export interface ShutdownOptions {
  readonly logger: Pick<StructuredLogger, "info" | "warn" | "error">;
  readonly farewellMs?: number;
  readonly drainMs?: number;
  readonly closeMs?: number;
  readonly exit?: (code: number) => void;
}

export interface Shutdown {
  /**
   * True from the moment shutdown starts. The worker gateway reads it to give
   * the long restart lease to the workers that beat while the api leaves.
   */
  leaving(): boolean;
  /** Answers not-ready from the moment shutdown starts, ahead of `probe`. */
  readiness(probe: ReadinessProbe): ReadinessProbe;
  /**
   * Aborted once the listeners stop accepting; long polls answer on it and
   * event streams end on it.
   */
  readonly stopWaiting: AbortSignal;
  /**
   * `fetch` as a listener serves it through a shutdown. Bun's graceful stop
   * leaves a kept-alive connection open and hands its next request to the
   * handler, also after `stop()` resolved, and the egress proxy sends an idle
   * worker's next poll down the connection that just answered it. So every
   * answer says what becomes of its connection: `connection: keep-alive`
   * while running, which is what the proxy keeps a connection on, and
   * `connection: close` once shutdown has started or when the handler gave up
   * on the rest of a body. A request that still
   * arrives when the resources close is answered a retryable 503 here: it
   * never reaches a handler whose pool is gone.
   */
  front<Rest extends unknown[]>(
    fetch: ListenerFetch<Rest>,
  ): ListenerFetch<Rest>;
  /**
   * readiness withdrawn → farewell wait → listeners stop accepting → long
   * polls answer → in-flight requests drain (bounded) → no handler is running and none
   * starts → `resources` close in the order given (bounded) → exit, non-zero
   * when a close failed or ran out of time. A second call exits at once: an
   * operator asking twice means now.
   */
  run(
    signal: string,
    listeners: readonly Listener[],
    resources: readonly Resource[],
  ): Promise<void>;
}

// Resolves to false when `work` is still running after `ms`; the work itself
// is abandoned, not cancelled.
async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

function saysClose({ headers }: Request | Response): boolean {
  return (headers.get("connection") ?? "")
    .split(",")
    .some((token) => token.trim().toLowerCase() === "close");
}

function shuttingDown(): Response {
  const requestId = crypto.randomUUID();
  return Response.json(
    apiErrorResponseSchema.parse({
      error: {
        code: "BACKEND_UNAVAILABLE",
        message: "The API is shutting down, retry",
        retryable: retryableOf("BACKEND_UNAVAILABLE"),
        request_id: requestId,
        details: null,
      },
    }),
    {
      status: 503,
      headers: {
        connection: "close",
        "retry-after": "1",
        "x-request-id": requestId,
      },
    },
  );
}

export function createShutdown(options: ShutdownOptions): Shutdown {
  const { logger } = options;
  const farewellMs = options.farewellMs ?? SHUTDOWN_FAREWELL_MS;
  const drainMs = options.drainMs ?? SHUTDOWN_DRAIN_MS;
  const closeMs = options.closeMs ?? SHUTDOWN_CLOSE_MS;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let started = false;
  let repeated = false;
  let endFarewell: (() => void) | undefined;
  const longPolls = new AbortController();
  // Requests inside a handler, counted here: Bun's count reaching zero once
  // does not stop a kept-alive connection from bringing another.
  let running = 0;
  let refusing = false;
  let emptied: (() => void) | undefined;

  return {
    stopWaiting: longPolls.signal,

    leaving: () => started,

    front(fetch) {
      return async (request, ...rest) => {
        if (refusing) return shuttingDown();
        running += 1;
        try {
          const response = await fetch(request, ...rest);
          // What the caller asked for, or the handler decided, is not
          // contradicted.
          if (started) response.headers.set("connection", "close");
          else if (!saysClose(request) && !saysClose(response)) {
            response.headers.set("connection", "keep-alive");
          }
          return response;
        } finally {
          running -= 1;
          // In the tick the last handler answers, so none starts in between.
          if (running === 0 && emptied !== undefined) {
            refusing = true;
            emptied();
          }
        }
      };
    },

    readiness(probe) {
      return async () =>
        started
          ? { ready: false, check: "shutdown", reason: "shutting down" }
          : probe();
    },

    async run(signal, listeners, resources) {
      if (started) {
        repeated = true;
        endFarewell?.();
        logger.warn("Shutdown signal repeated; exiting without draining", {
          signal,
        });
        exit(1);
        return;
      }
      started = true;
      logger.info("Shutdown started; readiness withdrawn", { signal });
      if (farewellMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, farewellMs);
          endFarewell = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        if (repeated) return;
      }

      const drained = listeners.map((listener) => listener.stop());
      longPolls.abort();
      logger.info("Stopped accepting connections", {
        in_flight: listeners.reduce((sum, l) => sum + l.pendingRequests, 0),
      });

      const drainBy = Date.now() + drainMs;
      let cut = !(await within(drainMs, Promise.allSettled(drained)));
      if (!cut && running > 0) {
        cut = !(await within(
          Math.max(drainBy - Date.now(), 0),
          new Promise<void>((resolve) => {
            emptied = resolve;
          }),
        ));
      }
      refusing = true;
      const closeBy = Date.now() + closeMs;
      const remaining = () => Math.max(closeBy - Date.now(), 0);
      if (cut) {
        logger.warn("Drain deadline passed; closing open connections", {
          drain_ms: drainMs,
          in_flight: listeners.reduce((sum, l) => sum + l.pendingRequests, 0),
        });
        await within(
          remaining(),
          Promise.allSettled(listeners.map((l) => l.stop(true))),
        );
      } else {
        logger.info("In-flight requests drained", {});
      }

      let failed = false;
      let closing: string | undefined;
      const closed = (async () => {
        for (const resource of resources) {
          closing = resource.name;
          try {
            await resource.close();
          } catch (error) {
            failed = true;
            logger.error("Closing a resource failed during shutdown", {
              resource: resource.name,
              error_name: error instanceof Error ? error.name : "Error",
            });
          }
        }
        closing = undefined;
      })();
      if (!(await within(remaining(), closed))) {
        logger.error("Closing resources ran out of time; exiting anyway", {
          close_ms: closeMs,
          resource: closing,
        });
        exit(1);
        return;
      }
      logger.info("Connections closed; exiting", {
        resources: resources.map((resource) => resource.name),
      });
      exit(failed ? 1 : 0);
    },
  };
}
