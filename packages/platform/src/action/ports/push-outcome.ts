import type {
  ApiErrorCode,
  GitHubPolicySource,
  PushReasonCode,
  PushRefusal,
} from "@werft-ai/contracts";

/** The code a refused push's receipt records; `push-errors.ts` has the words. */
export const pushRefusalCode = (
  refusal: PushRefusal,
  reasonCode?: PushReasonCode | null,
): ApiErrorCode =>
  reasonCode === "agent_deleted" || reasonCode === "merge_off"
    ? "GITHUB_REFUSED"
    : PUSH_REFUSAL_CODES[refusal];

const PUSH_REFUSAL_CODES: Record<PushRefusal, ApiErrorCode> = {
  session_stopped: "SESSION_STOPPED",
  no_repository: "PUSH_SOURCE_MISSING",
  target_refused: "FORBIDDEN",
  non_fast_forward: "REVISION_CONFLICT",
  not_a_commit: "FORBIDDEN",
  no_push_credential: "FORBIDDEN",
  push_failed: "BACKEND_UNAVAILABLE",
  remote_rejected: "BACKEND_UNAVAILABLE",
  github_refused: "GITHUB_REFUSED",
  repository_not_allowed: "FORBIDDEN",
  internal_registry_address: "FORBIDDEN",
  secret_found: "FORBIDDEN",
  secret_check_unfinished: "BACKEND_UNAVAILABLE",
  scan_settings_changed: "FORBIDDEN",
  unrelated_history: "FORBIDDEN",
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
      /** `merge_off` only: no person asked for the turn. */
      unasked?: true;
      /** Set once the remote is known, so the receipt can name it. */
      remoteUrl?: string;
      remoteRef?: string;
    };
