import { createLogger, type StructuredLogger } from "@werft-ai/observability";
import { streamSSE } from "hono/streaming";
import { type ApiRouter, apiRoute } from "../../app.ts";
import type { ConsoleSubscriber } from "../../console-notifier.ts";
import type { SessionEventWakeup } from "../../session-notifier.ts";
import { SSE_KEEPALIVE_MS, sleep } from "./events.ts";

export interface ConsoleStreamOptions {
  notifier: { subscribe(subscriber: ConsoleSubscriber): () => void };
  /** Wakes a stream whose sign-in may have just ended. */
  wakeup: SessionEventWakeup;
  keepaliveMs?: number;
  /** Aborted when the process starts shutting down: every stream ends. */
  stopWaiting?: AbortSignal;
  logger?: Pick<StructuredLogger, "info">;
}

export function registerConsoleRoutes(
  router: ApiRouter,
  options: ConsoleStreamOptions,
): void {
  const keepaliveMs = options.keepaliveMs ?? SSE_KEEPALIVE_MS;
  const logger = options.logger ?? createLogger();

  apiRoute(router, "streamConsoleEvents", async (context) => {
    const caller = context.get("caller");
    const reauthenticate = context.get("reauthenticate");
    const loginSessionId = context.get("webSession")?.sessionId;
    context.header("X-Accel-Buffering", "no");
    return streamSSE(context, async (stream) => {
      const closed = new AbortController();
      const close = (reason: string) => {
        if (closed.signal.aborted) return;
        closed.abort(reason);
        // A write held on backpressure fails instead of keeping it open.
        stream.abort();
      };
      stream.onAbort(() => close("client_disconnected"));
      const shutDown = () => close("shutting_down");
      if (options.stopWaiting?.aborted) shutDown();
      else options.stopWaiting?.addEventListener("abort", shutDown);

      // Nothing goes out past one keepalive since a check said yes; a check
      // that started before the sign-in may have ended vouches for nothing.
      let verifiedUntil = Date.now() + keepaliveMs;
      let wakes = 0;
      const verify = async (): Promise<boolean> => {
        const startedAt = Date.now();
        const wakesAtStart = wakes;
        let bound: ReturnType<typeof setTimeout> | undefined;
        let verdict = false;
        try {
          verdict = await Promise.race([
            reauthenticate(),
            new Promise<boolean>((resolve) => {
              bound = setTimeout(() => resolve(false), keepaliveMs / 2);
            }),
          ]);
        } catch {
          verdict = false;
        } finally {
          clearTimeout(bound);
        }
        if (!verdict) close("credential_revoked");
        else if (wakesAtStart === wakes) {
          verifiedUntil = startedAt + keepaliveMs;
        }
        return verdict;
      };
      const watchSignIn = () => {
        if (loginSessionId === undefined) return;
        void options.wakeup
          .wait(loginSessionId, closed.signal)
          .then(async () => {
            if (closed.signal.aborted) return;
            wakes += 1;
            verifiedUntil = 0;
            if (await verify()) watchSignIn();
          });
      };
      watchSignIn();

      // One frame at a time, each bounded by a keepalive: a client that
      // takes none for that long is gone.
      let queue: Promise<void> = Promise.resolve();
      const enqueue = (write: () => Promise<unknown>) => {
        queue = queue.then(async () => {
          if (closed.signal.aborted) return;
          if (Date.now() > verifiedUntil && !(await verify())) return;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const written = await Promise.race([
            write().then(() => true),
            new Promise<false>((resolve) => {
              timer = setTimeout(() => resolve(false), keepaliveMs);
            }),
          ]).finally(() => clearTimeout(timer));
          if (!written) close("write_stalled");
        });
      };

      const unsubscribe = options.notifier.subscribe({
        caller,
        send: (event) =>
          enqueue(() =>
            stream.writeSSE({
              event: event.event,
              data: JSON.stringify(event.data),
            }),
          ),
      });
      logger.info("Console stream opened", {});
      // A browser's fetch resolves on the first body byte.
      enqueue(() => stream.write(": connected\n\n"));
      try {
        for (let tick = 1; !closed.signal.aborted; tick += 1) {
          if ((await sleep(keepaliveMs / 2, closed.signal)) === "aborted") {
            break;
          }
          if (!(await verify())) break;
          if (tick % 2 === 0) enqueue(() => stream.write(": keepalive\n\n"));
        }
        await queue;
      } finally {
        unsubscribe();
        options.stopWaiting?.removeEventListener("abort", shutDown);
        close("ended");
        logger.info("Console stream closed", {
          reason: String(closed.signal.reason),
        });
      }
    });
  });
}
