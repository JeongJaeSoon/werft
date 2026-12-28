import type { StructuredLogger } from "@werft-ai/observability";
import { GitHubCallError, GitHubGateError } from "@werft-ai/platform";
import { githubReason } from "./github-reason.ts";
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

/** What GitHub answered a failed request, its rate limit and words included. */
export const callErrorOf = (what: string, error: unknown): GitHubCallError => {
  const { github_reason: reason, github_errors: errors = [] } =
    githubReason(error);
  const said = [reason, ...errors].filter((part) => part !== undefined);
  return new GitHubCallError(
    what,
    statusOf(error) ?? null,
    requestIdOf(error),
    rateLimitOf(
      (error as { response?: { headers?: Record<string, unknown> } })?.response
        ?.headers,
    ),
    githubRetryAt(error, new Date()),
    false,
    said.length === 0 ? null : said.join("; "),
  );
};

/** A one-request call's failure, logged without GitHub's words. */
export function onceFailure(
  logger: Pick<StructuredLogger, "warn"> | undefined,
  what: string,
  error: unknown,
): GitHubCallError | GitHubGateError {
  // Refused before it was sent: not GitHub's answer.
  if (error instanceof GitHubGateError) return error;
  const failed = callErrorOf(what, error);
  const { status, requestId } = failed;
  logger?.warn("GitHub request failed", {
    request: what,
    ...(status === null ? {} : { status }),
    error: error instanceof Error ? error.name : "response",
    ...(requestId === null ? {} : { github_request_id: requestId }),
  });
  return failed;
}
