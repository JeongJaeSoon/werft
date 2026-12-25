import type {
  AgentGitHub,
  ApiErrorCode,
  AttributionMismatchDetail,
  GitHubPolicyReceiptFields,
  GitHubPolicySource,
  PushAttached,
  PushReasonCode,
  PushReceiptResult,
  PushRefusal,
  PushRequest,
  PushRequestFlow,
  PushRequestOrigin,
  PushRequestSnapshot,
  ReceiptActor,
  RepositoryCeiling,
} from "@werft-ai/contracts";
import { AGENT_DELETED_REFUSAL } from "../../github/ports/github-gate.ts";
import { GITHUB_SETTINGS_UNSUPPORTED } from "./pull-requests.ts";

/** PUSH_REFUSAL_ERRORS, in the gate's words when the agent was deleted. */
export const pushRefusalError = (
  refusal: PushRefusal,
  reasonCode?: PushReasonCode | null,
): { code: ApiErrorCode; message: string } =>
  reasonCode === "agent_deleted"
    ? { code: "GITHUB_REFUSED", message: AGENT_DELETED_REFUSAL }
    : PUSH_REFUSAL_ERRORS[refusal];

/** What every refused push operation answers, and its receipt records. */
export const PUSH_REFUSAL_ERRORS: Record<
  PushRefusal,
  { code: ApiErrorCode; message: string }
> = {
  missing_scope: {
    code: "FORBIDDEN",
    message: "This credential does not hold sessions:approve",
  },
  preview_role: {
    code: "FORBIDDEN",
    message:
      "Only a person who manages this agent, signed in to the console, decides its preview session's push requests",
  },
  self_approval: {
    code: "FORBIDDEN",
    message:
      "The key that started this session cannot approve its push requests; another key or a person approves them",
  },
  unverified_principal: {
    code: "FORBIDDEN",
    message:
      "A push request needs a verified credential: an API key or a signed-in user",
  },
  not_found: { code: "NOT_FOUND", message: "Resource not found" },
  session_stopped: {
    code: "SESSION_STOPPED",
    message: "A stopped session cannot push",
  },
  no_repository: {
    code: "PUSH_SOURCE_MISSING",
    message: "The session has no repository to push to",
  },
  no_checkpoint: {
    code: "PUSH_SOURCE_MISSING",
    message: "The session has no committed checkpoint to push",
  },
  checkpoint_unavailable: {
    code: "CHECKPOINT_UNAVAILABLE",
    message: "The session's latest checkpoint could not be verified",
  },
  request_open: {
    code: "PUSH_REQUEST_OPEN",
    message:
      "The session already has an open push request to this repository and branch",
  },
  already_resolved: {
    code: "PUSH_REQUEST_RESOLVED",
    message: "The push request has already ended",
  },
  // Only in older receipts; nothing refuses with it now.
  already_decided: {
    code: "PUSH_REQUEST_RESOLVED",
    message: "The push request has already ended",
  },
  checkpoint_moved: {
    code: "CHECKPOINT_MOVED",
    message:
      "The session checkpointed again after the request pinned its commit; reject it and request a push of the new checkpoint",
  },
  commit_mismatch: {
    code: "CHECKPOINT_MOVED",
    message: "git_commit is not the commit this request pinned",
  },
  catalog_changed: {
    code: "CATALOG_MISMATCH",
    message:
      "The catalog entry for the repository changed after the request pinned it; request a push again",
  },
  target_refused: {
    code: "FORBIDDEN",
    message:
      "The platform pushes only to agent/<session-id> or agent/<session-id>-<branch>",
  },
  // The agent reads these: each says why, and who or what gets past it.
  default_branch: {
    code: "FORBIDDEN",
    message:
      "The target is the repository's default branch, which the platform never pushes to; nobody can allow it. Push the session's agent/<session-id> branch and open a pull request",
  },
  non_fast_forward: {
    code: "REVISION_CONFLICT",
    message:
      "The remote branch holds a commit the pinned commit does not build on; the platform never force-pushes. Fetch the remote branch, build on it, and request the push again in a later turn",
  },
  no_push_credential: {
    code: "FORBIDDEN",
    message: "The repository has no credential the platform can push with",
  },
  lease_expired: {
    code: "LEASE_EXPIRED",
    message: "The push was taken up and dropped too many times",
  },
  push_failed: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "The push broke off on the way to the repository host; the cause was not found. Request it again",
  },
  remote_rejected: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "The repository host turned the push down: the repository may be archived, a rule on the branch may forbid it, or the platform may have no write access. A person checks these on GitHub",
  },
  github_settings_unsupported: GITHUB_SETTINGS_UNSUPPORTED,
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
  // The agent reads this text in `get_push_request`: it says what to do.
  internal_registry_address: {
    code: "FORBIDDEN",
    message:
      "A file in the push (files lists them) holds the installation's internal package registry address, which means nothing outside it. Make the lockfile again with `bun install --frozen-lockfile`, or put the public registry's address back, commit, and call request_push again",
  },
  // The agent reads this text, also in the output of its own `git push`: it
  // says what to do, in steps a session may run without naming the file.
  secret_found: {
    code: "FORBIDDEN",
    message:
      "Nothing was pushed: a commit in the push holds what looks like a secret, or a file whose name says it is one (files says where, never the value). Take it out of every commit in the push, not only out of the latest files; nobody else has these commits yet: 1) `git reset <the last commit the repository already has on this branch, or the commit this branch started from>` undoes the commits not pushed yet and keeps your files; 2) take the value out of the file, and leave a secret file out of git, its name in .gitignore; 3) `git add` the other files by name, make the commits again with their messages, and push again. No comment and no ignore file in the push lets it by. When it is not a secret, a person adds `<path>:<rule>:<line>` to .gitleaksignore on the default branch on GitHub. A file kept out by its name is kept out also when the repository has it already and the commits only move it or change its mode; a person can push it themselves. When you cannot take it out, tell the requester which file and why",
  },
  secret_check_unfinished: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "Nothing was pushed: the commits in the push could not be checked for secrets to the end. Push again; when it happens again, push fewer commits or smaller files at a time, or tell the requester",
  },
  // The agent reads this text: it says what to do, and that the retry comes a
  // turn later because a checkpoint is taken when a turn ends.
  uncommitted_changes: {
    code: "FORBIDDEN",
    message:
      "The last checkpoint holds uncommitted changes to tracked files, so its commit is a platform snapshot, not yours. Commit them, then call request_push again in a later turn, after the turn in which you committed has ended",
  },
  unrelated_history: {
    code: "FORBIDDEN",
    message:
      "The commit shares no history with the repository's default branch",
  },
  approval_required: {
    code: "FORBIDDEN",
    message:
      "The agent's settings no longer push without approval; the request waits for a person again",
  },
  push_approval_removed: {
    code: "FORBIDDEN",
    message:
      "Push approval was removed; a request that waited for a person is closed without a push",
  },
  pinned_source_invalid: {
    code: "CHECKPOINT_UNAVAILABLE",
    message:
      "The checkpoint this request pinned no longer verifies for the session; reject it and request a push again",
  },
};

export type PushOperation = "request_push" | "resolve_push";

export type PushRefusalRecord = {
  ownerId: string;
  sessionId: string;
  /** Null: no one acted, the policy's approval lapsed. */
  actor: ReceiptActor | null;
  /** The request its decision names; null when no request asked. */
  requestId: string | null;
  operation: PushOperation;
  refusal: PushRefusal;
  result: PushReceiptResult;
  /** The turn that asked (`turns.id`), when one did: a routine's run is named on the record. */
  turnId?: number;
};

export type CreatePushRequestInput = {
  ownerId: string;
  sessionId: string;
  actor: ReceiptActor;
  /** The request its decision names; null from the intent runner. */
  requestId: string | null;
  idempotencyKey: string;
  payloadHash: string;
  repositoryId: string;
  /** `repositoryBinding` of the catalog entry when the request was made. */
  repositoryBinding: string;
  /** `pushBranchFor` of the session; absent, the one without a suffix. */
  targetBranch?: string;
  checkpointRevision: number;
  gitCommit: string;
  /**
   * `intent`: made by the intent runner from the revision a finished turn
   * pinned, so the create-time "pointer still on this revision" check does
   * not apply. Absent is `direct`.
   */
  origin?: PushRequestOrigin;
  /** Fixed at creation. Absent is `legacy`. */
  flow?: PushRequestFlow;
  /** The pull request the intent asked for once pushed; the PR drain runs it. */
  pullRequestIntent?: unknown;
  /**
   * The session's policy that allows the push: the request is approved in
   * the same transaction, decided by that policy. No person approves a push.
   */
  policyApproval: PushPolicyApproval;
  /** The policy the request ran under, for its receipt. */
  policyFields: GitHubPolicyReceiptFields;
  /** The turn that asked (`turns.id`), when one did: a routine's run is named on the receipt. */
  turnId?: number;
};

/** The policy that approved a push on its own. */
export type PushPolicyApproval = {
  releaseId: string;
  source: GitHubPolicySource;
  /** The agent settings' revision; null on a `release` session. */
  settingsRevision: number | null;
};

export type PushWriteResult =
  | { outcome: "written" | "replayed"; request: PushRequest }
  | { outcome: "conflict" }
  // The receipt recording the refusal is already committed.
  | {
      outcome: "refused";
      refusal: PushRefusal;
      receiptId: string;
      /** `pull_request_pending`: `request_open` because of an unfinished PR stage. */
      reason?: "pull_request_pending";
    };

/** An approved request the platform has taken to push. */
export type PushJob = {
  id: string;
  ownerId: string;
  sessionId: string;
  repositoryId: string;
  /** Null on a request made before the binding was pinned. */
  repositoryBinding: string | null;
  checkpointRevision: number;
  gitCommit: string;
  targetBranch: string;
  /** 1 on the first claim; each claim of an expired lease adds one. */
  attempt: number;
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

/**
 * A push request as a card shows it. `repositoryName`: the catalog's
 * owner/name, null when the catalog has no row for the id.
 */
export type PushRequestDisplay = {
  repositoryId: string;
  repositoryName: string | null;
  targetBranch: string;
  gitCommit: string;
  state: PushRequest["state"];
  decidedByUserId: string | null;
  createdAt: string;
};

export interface PushRequestDisplayReader {
  /** The request for display; null outside the owner's sessions. */
  displayOf(
    ownerId: string,
    sessionId: string,
    pushRequestId: string,
  ): Promise<PushRequestDisplay | null>;
}

export interface PushRequestStore {
  /** null when the session is not visible to the owner. */
  findSession(
    ownerId: string,
    sessionId: string,
  ): Promise<{
    repositoryId: string | null;
    agentDeleted?: boolean;
    stopped?: boolean;
    /** The session's checkpoint pointer; absent or null when unknown. */
    checkpointRevision?: number | null;
    /** The session row's attached list; null leaves the release's whole. */
    attached: string[] | null;
    /** `effectiveGitHubPolicy`'s, for another repository's push. */
    policySource: GitHubPolicySource;
    github: AgentGitHub | "invalid" | null;
    repositoryCeiling: RepositoryCeiling | null;
    /** False without an agent, or with its GitHub switch off. */
    githubEnabled: boolean;
    /** What a push to any repository needs now (`pushDecisionOf`). */
    push: PushAttached;
    /** What an `allow` push records as its approver; null without a release. */
    policyApproval: PushPolicyApproval | null;
    policyFields: GitHubPolicyReceiptFields;
  } | null>;
  /** Writes the refusal receipt and returns its id. */
  recordRefusal(input: PushRefusalRecord): Promise<string>;
  /**
   * The answer an earlier create with this Idempotency-Key gave, or null when
   * the key is new. Lets a retry replay without re-reading the checkpoint.
   */
  replayCreate(input: {
    ownerId: string;
    sessionId: string;
    idempotencyKey: string;
    payloadHash: string;
  }): Promise<PushWriteResult | null>;
  /**
   * Pins the request in one transaction with its receipt. Refuses a session
   * that already has an open request or whose pointer moved off
   * `checkpointRevision` since the caller read it.
   */
  create(input: CreatePushRequestInput): Promise<PushWriteResult>;
  list(ownerId: string, sessionId: string): Promise<PushRequest[] | null>;
  get(
    ownerId: string,
    sessionId: string,
    pushRequestId: string,
  ): Promise<PushRequest | null>;
  /**
   * Where one push stands (intent, push request, pull request stage), read
   * in one repeatable-read transaction so an intent turning into a request
   * cannot show two different pictures. Either id finds the same push once
   * they are linked. Null outside the owner's session.
   */
  snapshot(
    ownerId: string,
    sessionId: string,
    ref: { pushRequestId: string } | { pushIntentId: string },
  ): Promise<PushRequestSnapshot | null>;
  /**
   * approved → pushing for the oldest approved request no one else holds,
   * or a `pushing` one whose lease ran out (its pusher died), or null. The
   * claimer owns the row for `leaseMs`.
   *
   * Every approval is judged again here, in the claim's transaction, whoever
   * gave it: one the session's push policy no longer allows ends `rejected`
   * with a receipt. A `requested` request, which only an image from before
   * push approval was retired makes, ends the same way. Its attempts stay
   * counted, so a pusher still alive from before cannot finish it.
   */
  claimNextApproved(leaseMs: number): Promise<PushJob | null>;
  /**
   * Whether a claimed request may still go, asked right ahead of the send:
   * the push policy as the claim judged it, the agent's budget, and whether
   * who asked for the push could still ask for it.
   */
  stillAllowed(job: Pick<PushJob, "id">): Promise<boolean>;
  /**
   * pushing → pushed | failed, with a `push` receipt. False when the row is
   * no longer this attempt's: not pushing, or claimed again after its lease
   * ran out.
   */
  finish(
    job: Pick<PushJob, "id" | "attempt">,
    outcome: PushOutcome,
  ): Promise<boolean>;
}
