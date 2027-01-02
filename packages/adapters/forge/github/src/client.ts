import { Octokit } from "@octokit/core";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";
import type { StructuredLogger } from "@werft-ai/observability";
import { boundedBy, fitsRequest, type RequestBound } from "./request-bound.ts";
import { ANSWER_TOO_LARGE_STATUS, sendTimed } from "./timed-send.ts";

export const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_MAX_WAIT_SECONDS = 60;

export type Logger = Pick<StructuredLogger, "warn">;

const GitHubClient = Octokit.plugin(retry, throttling);
export type Client = InstanceType<typeof GitHubClient>;

export type ClientOptions = {
  /** What sends each request; the global `fetch` when omitted. */
  fetch?: typeof fetch;
  bound?: RequestBound;
  /** Tests only: scale of a retry or rate-limit wait (GitHub's is seconds). */
  retryAfterBaseMs?: number;
  /** Tests only: false drops the pause between writes. */
  paced?: boolean;
};

// Throttling's notification and write pacing waits between POSTs; tests that
// drive many writes, and the skill reader, which writes nothing, turn it off
// with a group that schedules at once.
const unpaced = {
  key: () => ({
    schedule: (
      _options: unknown,
      task: (...args: unknown[]) => unknown,
      ...args: unknown[]
    ) => task(...args),
  }),
} as never;

/** One client per API base, built on first use and kept by the returned lookup. */
export function clientsByBase(
  logger: Logger | undefined,
  pacing: ClientOptions,
): (apiBase: string) => Client {
  const clients = new Map<string, Client>();
  return (apiBase) => {
    const base = apiBase.replace(/\/+$/, "");
    let client = clients.get(base);
    if (client === undefined) {
      client = clientOf(base, logger, pacing);
      clients.set(base, client);
    }
    return client;
  };
}

export function clientOf(
  apiBase: string,
  logger: Logger | undefined,
  pacing: ClientOptions,
): Client {
  const onLimit =
    (limit: string) =>
    (
      retryAfter: number,
      options: {
        method?: string;
        url?: string;
        // Octokit's own type for it does not know the retry plugin's key.
        request?: object;
      },
      _octokit: unknown,
      retryCount: number,
    ) => {
      // A request that asked for no retry (a merge, a dispatch) may have
      // taken effect: the throttling plugin would send it again on its own.
      const asked = options.request as { retries?: number } | undefined;
      const retrying =
        asked?.retries !== 0 &&
        retryCount < RATE_LIMIT_RETRIES &&
        retryAfter <= RATE_LIMIT_MAX_WAIT_SECONDS &&
        fitsRequest(options, retryAfter);
      // `url` is the route template: it never carries a token.
      logger?.warn("GitHub rate limit", {
        limit,
        request: `${options.method} ${options.url}`,
        retry_after_seconds: retryAfter,
        retrying,
      });
      return retrying;
    };
  const client = new GitHubClient({
    baseUrl: apiBase,
    userAgent: "Werft",
    // Octokit's own log would print request errors with their headers.
    log: { debug() {}, info() {}, warn() {}, error() {} },
    request: { fetch: sendTimed(pacing.fetch) },
    // 429 is left to throttling, which waits the time GitHub names; this
    // plugin's own backoff would not.
    retry: {
      retries: RATE_LIMIT_RETRIES,
      doNotRetry: [
        400,
        401,
        403,
        404,
        410,
        ANSWER_TOO_LARGE_STATUS,
        422,
        429,
        451,
      ],
      ...(pacing.retryAfterBaseMs === undefined
        ? {}
        : { retryAfterBaseValue: pacing.retryAfterBaseMs }),
    },
    throttle: {
      onRateLimit: onLimit("primary"),
      onSecondaryRateLimit: onLimit("secondary"),
      ...(pacing.retryAfterBaseMs === undefined
        ? {}
        : { retryAfterBaseValue: pacing.retryAfterBaseMs }),
      ...(pacing.paced === false
        ? { write: unpaced, notifications: unpaced }
        : {}),
    },
  });
  return boundedBy(client, pacing.bound);
}
