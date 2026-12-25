import type {
  ApiErrorCode,
  AttributionMismatchDetail,
  GitHubPolicySource,
  PushReasonCode,
  PushRefusal,
} from "@werft-ai/contracts";
import { AGENT_DELETED_REFUSAL } from "../../github/ports/github-gate.ts";

/** PUSH_REFUSAL_ERRORS, in the gate's words when the agent was deleted. */
export const pushRefusalError = (
  refusal: PushRefusal,
  reasonCode?: PushReasonCode | null,
): { code: ApiErrorCode; message: string } =>
  reasonCode === "agent_deleted"
    ? { code: "GITHUB_REFUSED", message: AGENT_DELETED_REFUSAL }
    : PUSH_REFUSAL_ERRORS[refusal];

/**
 * What a refused push answers, and its receipt records. The agent reads these
 * in the output of its own `git push`: each says why, and who or what gets
 * past it.
 */
export const PUSH_REFUSAL_ERRORS: Record<
  PushRefusal,
  { code: ApiErrorCode; message: string }
> = {
  session_stopped: {
    code: "SESSION_STOPPED",
    message: "A stopped session cannot push",
  },
  no_repository: {
    code: "PUSH_SOURCE_MISSING",
    message: "The session has no repository to push to",
  },
  target_refused: {
    code: "FORBIDDEN",
    message: "The platform pushes only branches",
  },
  default_branch: {
    code: "FORBIDDEN",
    message:
      "The target is the repository's default branch, which the platform never pushes to; nobody can allow it. Push another branch and open a pull request",
  },
  non_fast_forward: {
    code: "REVISION_CONFLICT",
    message:
      "The remote branch holds a commit the pushed commit does not build on. Fetch the remote branch, build on it and push again",
  },
  no_push_credential: {
    code: "FORBIDDEN",
    message: "The repository has no credential the platform can push with",
  },
  push_failed: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "The push broke off on the way to the repository host; the cause was not found. Push again",
  },
  remote_rejected: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "The repository host turned the push down: the repository may be archived, a rule on the branch may forbid it, or the platform may have no write access. A person checks these on GitHub",
  },
  github_refused: {
    code: "GITHUB_REFUSED",
    message: "The GitHub gate refused the push",
  },
  repository_not_allowed: {
    code: "FORBIDDEN",
    message:
      "The agent's settings do not let this session push to this repository: it is not listed, or pushes to it are set to deny. A person who manages the agent can change that in the agent's GitHub settings; tell the requester",
  },
  attribution_mismatch: {
    code: "FORBIDDEN",
    message:
      "A commit lacks the author or trailers the platform issues for this session; details lists the commits",
  },
  internal_registry_address: {
    code: "FORBIDDEN",
    message:
      "A file in the push (files lists them) holds the installation's internal package registry address, which means nothing outside it. Make the lockfile again with `bun install --frozen-lockfile`, or put the public registry's address back, commit and push again",
  },
  // In steps a session may run without naming the file.
  secret_found: {
    code: "FORBIDDEN",
    message:
      "Nothing was pushed: a commit in the push holds what looks like a secret, or a file whose name says it is one (files says where, never the value). Take it out of every commit in the push, not only out of the latest files; nobody else has these commits yet: 1) `git reset <the last commit the repository already has on this branch, or the commit this branch started from>` undoes the commits not pushed yet and keeps your files; 2) take the value out of the file, and leave a secret file out of git, its name in .gitignore; 3) `git add` the other files by name, make the commits again with their messages, and push again. No comment and no ignore file in the push lets it by. When it is not a secret, a person adds `<path>:<rule>:<line>` to .gitleaksignore on the default branch on GitHub. When you cannot take it out, tell the requester which file and why",
  },
  secret_check_unfinished: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "Nothing was pushed: the commits in the push could not be checked for secrets to the end. Push again; when it happens again, push fewer commits or smaller files at a time, or tell the requester",
  },
  unrelated_history: {
    code: "FORBIDDEN",
    message:
      "The commit shares no history with the repository's default branch",
  },
};

/** The policy that approved a push on its own. */
export type PushPolicyApproval = {
  releaseId: string;
  source: GitHubPolicySource;
  /** The agent settings' revision; null on a `release` session. */
  settingsRevision: number | null;
};

export type PushOutcome =
  | {
      state: "pushed";
      remoteUrl: string;
      remoteRef: string;
      /** What the remote ref held before, or null when it was created. */
      previousCommit: string | null;
    }
  | {
      state: "failed";
      refusal: PushRefusal;
      reasonCode?: PushReasonCode;
      /** `attribution_mismatch` only. */
      mismatches?: AttributionMismatchDetail[];
      /** `internal_registry_address` and `secret_found`: places, never what is there. */
      files?: string[];
      /** `push_failed` only: a workflow run was being started on the branch. */
      runStarting?: true;
      /** Set once the remote is known, so the receipt can name it. */
      remoteUrl?: string;
      remoteRef?: string;
    };
