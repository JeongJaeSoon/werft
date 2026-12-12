import type { GitHubRateLimit } from "@werft-ai/platform";

function headerNumber(
  headers: Record<string, unknown> | undefined,
  name: string,
): number | null {
  const value = Number(headers?.[name]);
  return headers?.[name] === undefined || !Number.isFinite(value)
    ? null
    : value;
}

/** What a response's headers say of the rate limit it counted against. */
export function rateLimitOf(
  headers: Record<string, unknown> | undefined,
): GitHubRateLimit {
  const reset = headerNumber(headers, "x-ratelimit-reset");
  return {
    limit: headerNumber(headers, "x-ratelimit-limit"),
    remaining: headerNumber(headers, "x-ratelimit-remaining"),
    reset: reset === null ? null : new Date(reset * 1000),
    retryAfterSeconds: headerNumber(headers, "retry-after"),
  };
}

/**
 * When a request GitHub refused for its rate limit may be sent again, read
 * from the refusal the throttling plugin let through: the primary limit's
 * reset, a secondary limit's `retry-after` (a 403 that carries one is a
 * secondary limit whatever its words), or GraphQL's RATE_LIMITED (an answer
 * of 200 the plugin throws). Null for any other failure.
 */
export function githubRetryAt(error: unknown, now: Date): Date | null {
  const failed = error as {
    status?: unknown;
    message?: unknown;
    response?: {
      headers?: Record<string, unknown>;
      data?: { errors?: unknown };
    };
  } | null;
  const headers = failed?.response?.headers;
  const errors = failed?.response?.data?.errors;
  const throttled =
    failed?.status === 429 ||
    headers?.["x-ratelimit-remaining"] === "0" ||
    (failed?.status === 403 && headers?.["retry-after"] !== undefined) ||
    (typeof failed?.message === "string" &&
      /\bsecondary rate\b/i.test(failed.message)) ||
    (Array.isArray(errors) &&
      errors.some(
        (one) => (one as { type?: unknown } | null)?.type === "RATE_LIMITED",
      ));
  if (!throttled) return null;
  const { reset, retryAfterSeconds } = rateLimitOf(headers);
  const after =
    retryAfterSeconds === null
      ? null
      : new Date(now.getTime() + retryAfterSeconds * 1000);
  // GitHub names no time: the plugin's own wait for a secondary limit.
  const at = [reset, after].filter((one) => one !== null);
  return at.length === 0
    ? new Date(now.getTime() + 60_000)
    : new Date(Math.max(...at.map((one) => one.getTime())));
}
