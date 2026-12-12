import { SessionServiceError } from "../../access-control/index.ts";
import { OutboundRefusedError } from "../../ports/outbound-http.ts";
import { GitHubAppCheckError } from "../ports/github-app-store.ts";
import { GitHubCallError, type GitHubFailure } from "../ports/github-gate.ts";

/**
 * GitHub's rate limit is asked again once it lets the next request through.
 * No answer, a 5xx or our own timeout may mend by itself. A 404 is a wrong
 * API address or a repository or App the credential may not see; any other
 * refusal (a 401, a 403 without a rate-limit signal, any other 4xx) waits
 * on a person too.
 * No answer at all may also be a mistyped address: it is not told apart.
 */
export function githubFailureOf(error: unknown): GitHubFailure {
  if (error instanceof OutboundRefusedError) {
    return error.reason === "address_not_allowed"
      ? { kind: "permanent", reasonCode: "github_api_base" }
      : { kind: "transient" };
  }
  if (error instanceof GitHubCallError) {
    return byAnswer(error.status, error.retryAt);
  }
  if (error instanceof GitHubAppCheckError) {
    return byAnswer(error.status ?? null, error.retryAt ?? null);
  }
  return { kind: "transient" };
}

/** GitHub's answer to a request sent without octokit, read as above. */
export function githubAnswerFailure(
  status: number,
  headers: Headers,
  now: Date,
): GitHubFailure {
  return byAnswer(status, githubRetryAtOf(status, headers, now));
}

/**
 * When GitHub's rate limit lets the next request through, read from its
 * answer's headers as forge-github's `githubRetryAt` reads them: the primary
 * limit's reset or a `retry-after`, whichever is later, and a minute when
 * neither is named. A rate-limit refusal is a 429, a spent primary limit,
 * or a 403 with a `retry-after` (a secondary limit, whatever the primary
 * one has left); null for any other answer.
 */
export function githubRetryAtOf(
  status: number,
  headers: Headers,
  now: Date,
): Date | null {
  if (
    status !== 429 &&
    headers.get("x-ratelimit-remaining") !== "0" &&
    !(status === 403 && headers.has("retry-after"))
  ) {
    return null;
  }
  const reset = headerNumber(headers, "x-ratelimit-reset");
  const after = headerNumber(headers, "retry-after");
  const at = [
    ...(reset === null ? [] : [reset * 1000]),
    ...(after === null ? [] : [now.getTime() + after * 1000]),
  ];
  return new Date(at.length === 0 ? now.getTime() + 60_000 : Math.max(...at));
}

/**
 * The 503 a service answers for `failure`. Only what can mend carries a
 * Retry-After: GitHub's own time for its rate limit, else five seconds. A
 * permanent one names its reason and where to look, and no retry.
 */
export function githubUnavailable(
  failure: GitHubFailure,
  message: string,
  now: Date,
  retryReason?: string,
): SessionServiceError {
  if (failure.kind === "permanent") {
    return new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      `${message}: ${PERMANENT[failure.reasonCode]}`,
      undefined,
      { reason_code: failure.reasonCode },
    );
  }
  const retryAt = failure.kind === "rate_limited" ? failure.retryAt : null;
  return new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    message,
    {
      afterSeconds:
        retryAt === null
          ? 5
          : Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 1000)),
    },
    retryReason === undefined ? null : { reason_code: retryReason },
  );
}

const PERMANENT = {
  github_refused:
    "GitHub refused the request (its access, a repository's state or the like); asking again does not change it",
  github_api_base:
    "GitHub did not find it; check the GitHub API address and the access to what was asked",
} as const;

function byAnswer(status: number | null, retryAt: Date | null): GitHubFailure {
  if (retryAt !== null || status === 429) {
    return { kind: "rate_limited", retryAt };
  }
  if (status === null || status >= 500) return { kind: "transient" };
  // A redirect is followed nowhere: the API address names some other page.
  return {
    kind: "permanent",
    reasonCode:
      status === 404 || status < 400 ? "github_api_base" : "github_refused",
  };
}

function headerNumber(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  if (value === null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
