import { readApiError } from "@werft-ai/client";

import {
  AbortedError,
  APIError,
  ConnectionError,
  TimeoutError,
  type WerftError,
} from "./errors.ts";

/** Every method's last argument. `headers` can never set Authorization or Idempotency-Key. */
export interface RequestOptions {
  signal?: AbortSignal;
  /** Per attempt. */
  timeoutMs?: number;
  maxRetries?: number;
  headers?: Record<string, string>;
}

/** Commands that take an Idempotency-Key. Without one, a key is made per call and sent on every retry. */
export interface MutationOptions extends RequestOptions {
  idempotencyKey?: string;
}

export interface RetryPolicy {
  maxRetries: number;
  maxRetryDelayMs: number;
  timeoutMs: number;
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  random?: () => number;
}

/**
 * `read` and `keyed` calls are retried; an `unkeyed` command is sent once,
 * since the server may have run it.
 */
export type CallKind = "read" | "keyed" | "unkeyed";

export interface AttemptInit {
  signal: AbortSignal;
  headers: Record<string, string>;
  idempotencyKey: string;
}

export type Attempt<T> = (
  init: AttemptInit,
) => Promise<{ data?: T; error?: unknown; response: Response }>;

const RESERVED_HEADERS = new Set(["authorization", "idempotency-key"]);

export function checkHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  for (const name of Object.keys(headers ?? {}))
    if (RESERVED_HEADERS.has(name.toLowerCase()))
      throw new TypeError(`headers cannot set ${name}`);
  return { ...headers };
}

/** The one place for deadlines, retries, the Idempotency-Key and error mapping. */
export async function call<T>(
  policy: RetryPolicy,
  kind: CallKind,
  attempt: Attempt<T>,
  options: MutationOptions = {},
): Promise<T> {
  const headers = checkHeaders(options.headers);
  const key =
    kind === "keyed"
      ? (options.idempotencyKey ?? crypto.randomUUID())
      : undefined;
  const { signal } = options;
  const maxRetries = options.maxRetries ?? policy.maxRetries;
  const timeoutMs = options.timeoutMs ?? policy.timeoutMs;
  const sleep = policy.sleep ?? abortableSleep;
  const random = policy.random ?? Math.random;

  for (let retry = 0; ; retry++) {
    const attempts = retry + 1;
    const tags = { attempts, idempotencyKey: key };
    if (signal?.aborted)
      throw new AbortedError(signal.reason, { ...tags, attempts: retry });
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    let failure: WerftError;
    let retryable: boolean;
    try {
      const { data, error, response } = await attempt({
        signal: signal
          ? AbortSignal.any([signal, deadline.signal])
          : deadline.signal,
        headers,
        idempotencyKey: key ?? "",
      });
      if (response.ok) return data as T;
      const fields = readApiError(response, error);
      // Without a string code the SDK treats the entire body as a proxy response.
      const api = fields.code === undefined ? undefined : fields;
      failure = new APIError(
        response.status,
        fields.code ?? "UNKNOWN",
        api?.message ?? (response.statusText || `HTTP ${response.status}`),
        {
          ...tags,
          requestId: api?.requestId ?? response.headers.get("x-request-id"),
          details: api?.details,
          retryable: fields.retryable,
          retryAfterMs: fields.retryAfterMs,
        },
      );
      retryable = isRetryable(response.status, api, kind);
    } catch (cause) {
      if (signal?.aborted) throw new AbortedError(signal.reason, tags);
      failure = deadline.signal.aborted
        ? new TimeoutError(`No response within ${timeoutMs} ms`, tags)
        : new ConnectionError(
            cause instanceof Error ? cause.message : String(cause),
            { ...tags, cause },
          );
      retryable = kind !== "unkeyed";
    } finally {
      clearTimeout(timer);
    }

    if (!retryable || retry >= maxRetries) throw failure;
    let wait =
      random() * Math.min(500 * 2 ** retry, 8_000, policy.maxRetryDelayMs);
    if (failure instanceof APIError && failure.retryAfterMs !== undefined) {
      if (failure.retryAfterMs > policy.maxRetryDelayMs) throw failure;
      wait = failure.retryAfterMs;
    }
    await sleep(wait, signal);
    if (signal?.aborted) throw new AbortedError(signal.reason, tags);
  }
}

/** Retries after the first attempt when the caller does not say. */
export const DEFAULT_MAX_RETRIES = 3;

// What a proxy or load balancer answers while the API restarts behind it.
const GATEWAY_STATUSES = new Set([502, 503, 504]);

/**
 * An unkeyed command is never sent twice, whatever the answer says: even a
 * retryable 503 may come after the server ran it (the request deadline). 409
 * is always a state conflict and 500 a server bug. A gateway status without
 * the API's error body came from a proxy in front of it.
 */
function isRetryable(
  status: number,
  error: { retryable: boolean } | undefined,
  kind: CallKind,
): boolean {
  if (kind === "unkeyed" || status === 409 || status === 500) return false;
  return error?.retryable ?? GATEWAY_STATUSES.has(status);
}

/** A failure `call` would have retried: worth another try on the next poll. */
export function isTransient(error: unknown): boolean {
  if (error instanceof ConnectionError || error instanceof TimeoutError)
    return true;
  if (!(error instanceof APIError)) return false;
  if (error.status === 409 || error.status === 500) return false;
  return (
    error.retryable ||
    (GATEWAY_STATUSES.has(error.status) && error.code === "UNKNOWN")
  );
}

export function abortableSleep(
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
