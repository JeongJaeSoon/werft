import { AUDIT_EXPORT_MEDIA_TYPE } from "@werft-ai/contracts";
import {
  currentDeadline,
  RequestDeadline,
  RequestDeadlineExceededError,
  runWithDeadline,
  runWithRequestSignal,
} from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import type { Context, Next } from "hono";
import type { ApiEnvironment } from "./app.ts";

// One /v1 request, start to response: the key lookup, the body, the pool
// wait and the whole transaction. Each pool stage has its own timeout
// (apps/control-host/src/api/pool.ts), but a degraded database that answers every
// statement just inside statement_timeout would otherwise stack them past any
// proxy's patience; this is the sum's cap.
export const REQUEST_DEADLINE_MS = 30_000;
// Bun's idle clock while a /v1 handler works: a backstop above the deadline,
// so the deadline's 503 is always what the client sees and a handler stuck
// outside the database is still cut off eventually.
export const REQUEST_IDLE_TIMEOUT_SECONDS = 40;
// Bun's default, restored once the response is decided so a kept-alive
// connection that sends nothing more is closed rather than held forever.
// Event streams stay off it: they write on their own keepalive clock.
export const RESPONSE_IDLE_TIMEOUT_SECONDS = 10;
// After a response that says `Connection: close`. Bun does not close on that
// header while request bytes are still unread, and rounds its idle clock to
// ~4 s ticks, so the 10 s default held a stalled sender's socket 8-12 s past
// the 408.
export const CLOSING_IDLE_TIMEOUT_SECONDS = 1;

const STREAM_MEDIA_TYPES = ["text/event-stream", AUDIT_EXPORT_MEDIA_TYPE];

/** The largest file a message takes, at 1 Mbit/s and with its store's time. */
export const FILE_UPLOAD_DEADLINE_MS = 10 * 60_000;

/** The one route that reads its body itself, as it comes: no other may. */
export const isFileUpload = ({ method, path }: Context["req"]) =>
  method === "POST" && /^\/v1\/files\/?$/.test(path);

export interface RequestDeadlineOptions {
  deadlineMs?: number;
  logger: StructuredLogger;
  // The response the client gets when the deadline passes first.
  expired: () => Error;
}

export function requestDeadline(options: RequestDeadlineOptions) {
  return async (context: Context<ApiEnvironment>, next: Next) => {
    const deadlineMs =
      options.deadlineMs ??
      (isFileUpload(context.req)
        ? FILE_UPLOAD_DEADLINE_MS
        : REQUEST_DEADLINE_MS);
    const setIdleTimeout = context.env?.setIdleTimeout ?? (() => {});
    const deadline = new RequestDeadline(performance.now() + deadlineMs);
    context.set("handlerIdleSeconds", REQUEST_IDLE_TIMEOUT_SECONDS);
    setIdleTimeout(REQUEST_IDLE_TIMEOUT_SECONDS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<"expired">((resolve) => {
      timer = setTimeout(() => resolve("expired"), deadlineMs);
    });
    // Hono's compose turns a handler error into the onError response inside
    // next(), so this settles with the route's answer either way.
    const handled = runWithDeadline(deadline, next).then(() => "done" as const);
    const outcome = await Promise.race([handled, expired]);
    clearTimeout(timer);
    if (outcome === "expired") {
      // Whatever the handler holds is dropped now, a statement in flight
      // included; if that statement was a COMMIT the server had already
      // applied, the client's retry with its Idempotency-Key replays the
      // result.
      deadline.expire();
      handled.catch(() => {});
      options.logger.warn("API request deadline exceeded", {
        method: context.req.method,
        path: context.req.path,
        deadline_ms: deadlineMs,
      });
      setIdleTimeout(RESPONSE_IDLE_TIMEOUT_SECONDS);
      throw options.expired();
    }
    // The response is decided, and is what the client gets even if the timer
    // was merely late: a handler that finished has nothing left to cancel.
    // Anything that keeps running for the response (an SSE stream) runs on
    // its own clocks.
    deadline.finish();
    // An audit export can sit between pages, or wait its turn, longer than
    // the default idle clock; its credential watchdog and stalled-write
    // check bound it.
    const contentType = context.res.headers.get("Content-Type") ?? "";
    const streaming = STREAM_MEDIA_TYPES.some((type) =>
      contentType.startsWith(type),
    );
    const closing = context.res.headers.get("Connection") === "close";
    setIdleTimeout(
      streaming
        ? 0
        : closing
          ? CLOSING_IDLE_TIMEOUT_SECONDS
          : RESPONSE_IDLE_TIMEOUT_SECONDS,
    );
  };
}

/**
 * Runs `work` under a deadline of its own, and apart from the client's
 * hang-up. What a handler must still write once its request has timed out
 * or its client has gone, a result or a lease to let go, is otherwise
 * refused by the request's deadline, which stays in force past the 503.
 */
export function beyondRequest<A extends unknown[], T>(
  work: (...args: A) => Promise<T>,
  deadlineMs = REQUEST_DEADLINE_MS,
): (...args: A) => Promise<T> {
  return (...args) =>
    runWithDeadline(new RequestDeadline(performance.now() + deadlineMs), () =>
      runWithRequestSignal(undefined, () => work(...args)),
    );
}

// Kept back from what an answer that is ready may still wait for, so the
// request's own deadline never overtakes it.
export const ANSWER_RESERVE_MS = 250;

/**
 * Runs `work` for `limitMs` at most, the wait for a connection included, and
 * for less when the request has less left. Past that it rejects, whether or
 * not `work` ever settles, and what `work` holds of the pool is let go.
 */
export async function withinRequest<T>(
  limitMs: number,
  work: () => Promise<T>,
): Promise<T> {
  const left = currentDeadline()?.remainingMs() ?? Number.POSITIVE_INFINITY;
  const ms = Math.min(limitMs, left - ANSWER_RESERVE_MS);
  if (ms <= 0) throw new RequestDeadlineExceededError();
  const deadline = new RequestDeadline(performance.now() + ms);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      deadline.expire();
      reject(new RequestDeadlineExceededError());
    }, ms);
  });
  try {
    return await Promise.race([runWithDeadline(deadline, work), expired]);
  } finally {
    clearTimeout(timer);
  }
}

// Wall-clock cap on receiving a body. The idle clock alone never fires on a
// sender that drips a byte at a time. 64 KiB (REQUEST_BODY_MAX_BYTES) in
// 15 s is 4 KiB/s, and a route's own larger limit that much faster; the time
// also counts against REQUEST_DEADLINE_MS.
export const BODY_DEADLINE_MS = 15_000;

export type BodyRead =
  | { kind: "read"; bytes: ArrayBuffer }
  | { kind: "timeout" }
  | { kind: "too_large" };

// Reads the body while it is within `maxBytes`. Past that, and on timeout,
// the read is cancelled: a body sent in chunks tells no length ahead, and
// Bun's own cap does not stop it. The caller's answer has to close the
// connection, whose rest nobody reads.
export async function readBodyWithin(
  request: Request,
  deadlineMs: number,
  maxBytes: number,
): Promise<BodyRead> {
  if (!request.body) {
    return { kind: "read", bytes: new ArrayBuffer(0) };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadlineMs);
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), expired]);
      if (next === "timeout") {
        reader.cancel().catch(() => {});
        return { kind: "timeout" };
      }
      if (next.done) {
        break;
      }
      size += next.value.byteLength;
      if (size > maxBytes) {
        reader.cancel().catch(() => {});
        return { kind: "too_large" };
      }
      chunks.push(next.value);
    }
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "read", bytes: bytes.buffer };
}
