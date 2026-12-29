import type {
  ApiErrorCode,
  GitHubPolicySource,
  PushReasonCode,
  PushRefusal,
} from "@werft-ai/contracts";
import { AGENT_DELETED_REFUSAL } from "../../github/ports/github-gate.ts";

/** Said wherever a session that never merges pull requests is refused it. */
export const NEVER_MERGES_HERE =
  "This agent cannot merge pull requests in this session: it updates packages for a routine, or goes on from a session that does. No setting changes that. Tell the person that you cannot do it here, and that they can merge on GitHub, or ask in a new session that does not go on from this one.";

const REASON_MESSAGES: Partial<Record<PushReasonCode, string>> = {
  agent_deleted: AGENT_DELETED_REFUSAL,
  merge_off:
    "This push would bring the commits of an open pull request into the branch that pull request merges into, and merging pull requests is off for this agent. Push without those commits, or tell the person that this agent cannot merge the pull request and where merging is turned on: the agent's GitHub settings and the workspace's App integrations > GitHub",
};

/** PUSH_REFUSAL_ERRORS, or a narrower reason's own words. */
export const pushRefusalError = (
  refusal: PushRefusal,
  reasonCode?: PushReasonCode | null,
): { code: ApiErrorCode; message: string } => {
  const message = reasonCode == null ? undefined : REASON_MESSAGES[reasonCode];
  return message === undefined
    ? PUSH_REFUSAL_ERRORS[refusal]
    : { code: "GITHUB_REFUSED", message };
};

/**
 * What a refused push answers, and its receipt records. The agent reads these
 * in the output of its own `git push`, one for each branch or tag: each says
 * why, and who or what gets past it.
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
    message: "A session pushes only branches and tags",
  },
  non_fast_forward: {
    code: "REVISION_CONFLICT",
    message:
      "Someone moved it on the remote after this push had read it, so nothing was overwritten. Fetch it, build on what came in and push again",
  },
  not_a_commit: {
    code: "FORBIDDEN",
    message:
      "A branch holds a commit and a tag points at one; what was pushed names something else",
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
  internal_registry_address: {
    code: "FORBIDDEN",
    message:
      "A file in the push (files lists them) holds the installation's internal package registry address, which means nothing outside it. Make the lockfile again with `bun install --frozen-lockfile`, or put the public registry's address back, commit and push again",
  },
  // In steps a session may run without naming the file.
  secret_found: {
    code: "FORBIDDEN",
    message:
      "This was not pushed: a commit in the push holds what looks like a secret, or a file whose name says it is one (files says where, never the value). Take it out of every commit in the push, not only out of the latest files; nobody else has these commits yet: 1) `git reset <the last commit the repository already has on this branch, or the commit this branch started from>` undoes the commits not pushed yet and keeps your files; 2) take the value out of the file, and leave a secret file out of git, its name in .gitignore; 3) `git add` the other files by name, make the commits again with their messages, and push again. When files names a tag's message, make the tag again with another one. No comment and no ignore file in the push lets it by. When it is a placeholder, write it as `<your-token>`, and make a test's value while the test runs. When it is not a secret, a person adds `<path>:<rule>:<line>` to .gitleaksignore on the default branch on GitHub. A file kept out by its name is kept out also when the repository has it already and the commits only move it or change its mode; a person can push it themselves. When you cannot take it out, tell the requester which file and why",
  },
  secret_check_unfinished: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "This was not pushed: the commits in the push could not be checked for secrets to the end. Push again; when it happens again, push fewer commits or smaller files at a time, or tell the requester",
  },
  scan_settings_changed: {
    code: "FORBIDDEN",
    message:
      "A person has to merge the files that say what the secret check lets by (files lists them) into the default branch on GitHub. Everything else in the push can go without them: leave them out and push again, or push them to another branch and open a pull request",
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
      /** Places or files the refusal is about, never what is there. */
      files?: string[];
      /** `remote_rejected` only: why, in the repository host's own words. */
      said?: string;
      /** `push_failed` only: a workflow run was being started on the branch. */
      runStarting?: true;
      /** `push_failed` only: what it was checked against changed meanwhile. */
      settingsChanged?: true;
      /** `merge_off` only: it is the session that never merges, not a switch. */
      neverMerges?: true;
      /** Set once the remote is known, so the receipt can name it. */
      remoteUrl?: string;
      remoteRef?: string;
    };
