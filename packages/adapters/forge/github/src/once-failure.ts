import type { StructuredLogger } from "@werft-ai/observability";
import { GitHubCallError, GitHubGateError } from "@werft-ai/platform";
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
