import type { StructuredLogger } from "@werft-ai/observability";
import {
  ForgeCredentialError,
  GitHubCallError,
  GitHubGateError,
  githubFailureOf,
  unansweredStatus,
} from "@werft-ai/platform";
import { githubReason } from "./github-reason.ts";
import { mayBeDone } from "./guarded-writes.ts";
import { githubRetryAt, rateLimitOf } from "./retry-at.ts";

export const statusOf = (error: unknown): number | undefined =>
  typeof (error as { status?: unknown })?.status === "number"
    ? (error as { status: number }).status
    : undefined;

const requestIdOf = (error: unknown): string | null => {
  const id = (error as { response?: { headers?: Record<string, unknown> } })
    ?.response?.headers?.["x-github-request-id"];
  return typeof id === "string" ? id.slice(0, 64) : null;
};

/** A one-request call's failure, logged, with the response's rate limit. */
export function onceFailure(
  logger: Pick<StructuredLogger, "warn"> | undefined,
  what: string,
  error: unknown,
  /** GitHub's words, for a request that carries no caller value. */
  said: string | null = null,
): GitHubCallError | GitHubGateError {
  // Refused before it was sent: not GitHub's answer.
  if (error instanceof GitHubGateError) return error;
  const status = statusOf(error) ?? null;
  const requestId = requestIdOf(error);
  logger?.warn("GitHub request failed", {
    request: what,
    ...(status === null ? {} : { status }),
    error: error instanceof Error ? error.name : "response",
    ...(requestId === null ? {} : { github_request_id: requestId }),
  });
  return new GitHubCallError(
    what,
    status,
    requestId,
    rateLimitOf(
      (error as { response?: { headers?: Record<string, unknown> } })?.response
        ?.headers,
    ),
    githubRetryAt(error, new Date()),
    false,
    said,
  );
}

// The status, the error's class and GitHub's reason (githubReason), never the
// error itself: an octokit error carries the request, whose headers hold the
// JWT or the token.
export function failure(
  logger: Pick<StructuredLogger, "warn"> | undefined,
  what: string,
  cause: unknown,
  writes = false,
): ForgeCredentialError | GitHubGateError {
  if (
    cause instanceof ForgeCredentialError ||
    cause instanceof GitHubGateError
  ) {
    return cause;
  }
  const status = statusOf(cause);
  const error = cause instanceof Error ? cause.name : "response";
  logger?.warn("GitHub request failed", {
    request: what,
    ...(status === undefined ? {} : { status }),
    error,
    ...githubReason(cause),
  });
  return new ForgeCredentialError(
    `GitHub ${what} failed${status === undefined ? ` (${error})` : ` (${status})`}`,
    null,
    mayMend(what, cause),
    false,
    writes && (unansweredStatus(status) || mayBeDone(cause)),
  );
}

const mayMend = (what: string, cause: unknown): boolean =>
  githubFailureOf(
    new GitHubCallError(
      what,
      statusOf(cause) ?? null,
      null,
      null,
      githubRetryAt(cause, new Date()),
    ),
  ).kind !== "permanent";
