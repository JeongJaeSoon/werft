import { ApiError, retryHints } from "@werft-ai/client";

/**
 * Waits before each new attempt; one wait per retry, so its length is the
 * retry limit for reads and for writes that carry an Idempotency-Key.
 */
export const READ_RETRY_DELAYS_MS: readonly number[] = [300, 1_000, 2_000];

/**
 * The longest Retry-After the client waits out. A server asking for more is
 * not recovering in a moment, so the answer goes to the screen.
 */
const RETRY_AFTER_MAX_MS = 3_000;

/** What openapi-fetch calls: one Request, no init. */
type Fetch = (request: Request) => Promise<Response>;

const SAFE_METHODS = new Set(["GET", "HEAD"]);
// What a proxy or load balancer answers while the API restarts behind it.
const GATEWAY_STATUSES = new Set([502, 503, 504]);

/**
 * Whether the client already asked again before this error reached the
 * caller; a query retrying it too would multiply the requests. A
 * NETWORK_ERROR is not known to be: the connection may have dropped while a
 * body was read, after the fetch had answered.
 */
export function retriedByClient(error: unknown): boolean {
  return error instanceof ApiError && GATEWAY_STATUSES.has(error.status);
}

// Who the caller is and what they may see do not change by asking again.
const REFUSALS = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"]);

/**
 * Whether a query that retries should ask again: react-query's default three
 * times, none for a refusal or for what the client already retried.
 */
export function worthAsking(failures: number, error: unknown): boolean {
  if (error instanceof ApiError && REFUSALS.has(error.code)) return false;
  return !retriedByClient(error) && failures < 3;
}

/**
 * A fetch that asks again when a GET or HEAD meets a gateway status or a
 * dropped connection. A write is asked again only when it carries an
 * Idempotency-Key, so the server answers a repeat with the first result, and
 * only after an answer with Retry-After: the server refused it before doing
 * it. Any other write is sent once. An event stream keeps its own reconnect.
 * An answer with Retry-After is waited out, at least as long as the server
 * said; one asking for more than RETRY_AFTER_MAX_MS, or a value that cannot
 * be read, is left to the caller.
 */
export function retryingFetch(
  fetch: Fetch,
  delaysMs: readonly number[] = READ_RETRY_DELAYS_MS,
): Fetch {
  return async (request) => {
    if (request.headers.get("accept")?.includes("text/event-stream"))
      return fetch(request);
    if (request.signal.aborted) throw request.signal.reason;
    const safe = SAFE_METHODS.has(request.method.toUpperCase());
    const keyed = (request.headers.get("idempotency-key") ?? "") !== "";
    const retries = safe || keyed ? delaysMs : [];
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= retries.length;
      let response: Response;
      try {
        // The original stays unread so every attempt, with its body and
        // headers (the Idempotency-Key included), starts from the same one.
        response = await fetch(request.clone());
      } catch (cause) {
        if (last || !safe || request.signal.aborted) throw cause;
        await wait(retries[attempt] ?? 0, request.signal);
        continue;
      }
      if (!GATEWAY_STATUSES.has(response.status)) return response;
      const hinted = response.headers.has("retry-after");
      const retryAfterMs = hinted ? readRetryAfter(response) : undefined;
      if (
        last ||
        (!safe && !hinted) ||
        (hinted &&
          (retryAfterMs === undefined || retryAfterMs > RETRY_AFTER_MAX_MS))
      )
        return withErrorCode(response);
      await response.body?.cancel();
      await wait(
        Math.max(retries[attempt] ?? 0, retryAfterMs ?? 0),
        request.signal,
      );
    }
  };
}

/** Retry-After in ms, from its seconds or its HTTP-date form; none if unreadable. */
function readRetryAfter(response: Response): number | undefined {
  const seconds = retryHints(response, null).retryAfterMs;
  if (seconds !== undefined) return seconds;
  const header = response.headers.get("retry-after") ?? "";
  // An HTTP-date starts with a day name; Date.parse alone also reads "-1".
  const date = /^[A-Za-z]{3}/.test(header) ? Date.parse(header) : Number.NaN;
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * The code this app gives a call that needed the key service while it could
 * not be used. The API answers BACKEND_UNAVAILABLE, which several screens
 * read as a cause of their own.
 */
export const KEY_SERVICE_UNUSABLE = "KEY_SERVICE_UNUSABLE";

/**
 * A gateway's own page has no API error code and would read as UNKNOWN; it
 * reads as BACKEND_UNAVAILABLE, so a screen says to try again shortly. An
 * answer the API wrote keeps its code, but for the key service's.
 */
async function withErrorCode(response: Response): Promise<Response> {
  let said: Record<string, unknown> | undefined;
  try {
    said = JSON.parse(await response.clone().text())?.error;
  } catch {}
  const byKeyService =
    (said?.details as { reason_code?: unknown } | null | undefined)
      ?.reason_code === "key_service";
  if (typeof said?.code === "string" && !byKeyService) return response;
  await response.body?.cancel();
  // Only what still describes the new body: a copied Content-Length: 0 would
  // have it skipped unread.
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of ["x-request-id", "retry-after"]) {
    const value = response.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const body = {
    error: byKeyService
      ? { ...said, code: KEY_SERVICE_UNUSABLE }
      : {
          code: "BACKEND_UNAVAILABLE",
          message: response.statusText || `HTTP ${response.status}`,
          retryable: true,
        },
  };
  return new Response(JSON.stringify(body), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}
