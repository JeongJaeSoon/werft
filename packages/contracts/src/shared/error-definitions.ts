import type { ApiErrorCode } from "./error.ts";

/**
 * What kind of failure a code is. Each groups the HTTP statuses of its codes;
 * a code that is no response (a session event) still has one.
 */
export type ErrorCategory =
  | "invalid_request"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "limited"
  | "unavailable"
  | "outside"
  | "internal";

export type ErrorDefinition = {
  readonly category: ErrorCategory;
  /** The answer's status; null for a code that is never an HTTP answer. */
  readonly status:
    | 400
    | 401
    | 403
    | 404
    | 408
    | 409
    | 410
    | 412
    | 413
    | 422
    | 428
    | 429
    | 500
    | 502
    | 503
    | null;
  /** What a retry is worth when the place that makes the error says nothing. */
  readonly retryable: boolean;
};

const row = (
  category: ErrorCategory,
  status: ErrorDefinition["status"],
  retryable = false,
): ErrorDefinition => ({ category, status, retryable });

/** Every API error code, once: its kind, its HTTP status and its retry. */
export const API_ERROR_DEFINITIONS: Readonly<
  Record<ApiErrorCode, ErrorDefinition>
> = {
  ACCOUNT_DISABLED: row("conflict", 409),
  ADMIN_SUBJECT_INACTIVE: row("conflict", 409),
  AGENT_IDENTITY_TAKEN: row("conflict", 409),
  AGENT_NOT_ACTIVE: row("conflict", 409),
  AGENT_NOT_OWNERLESS: row("conflict", 409),
  AGENT_NOT_RUNNABLE: row("conflict", 409),
  ALREADY_EXISTS: row("conflict", 409),
  BACKEND_UNAVAILABLE: row("unavailable", 503, true),
  BAD_REQUEST: row("invalid_request", 400),
  BOOTSTRAP_DONE: row("conflict", 409),
  // The worker gateway's: a run that would spend past its budget.
  BUDGET_EXCEEDED: row("forbidden", 403),
  CATALOG_MISMATCH: row("conflict", 409),
  CHECKPOINT_MOVED: row("conflict", 409),
  CHECKPOINT_UNAVAILABLE: row("conflict", 409),
  CONFIG_TOKEN_INVALID: row("conflict", 409),
  CONTROL_SUPERSEDED: row("conflict", 409),
  CREDENTIAL_REF_IN_USE: row("conflict", 409),
  CREDENTIAL_UNBOUND: row("conflict", 409),
  // Only the Slack channel search's own cursor; session events would answer 410.
  CURSOR_EXPIRED: row("invalid_request", 400),
  DECISION_MODEL_REQUIRED: row("conflict", 409),
  ENDPOINT_RETIRED: row("not_found", 410),
  FORBIDDEN: row("forbidden", 403),
  GITHUB_APP_CONFLICT: row("conflict", 409),
  GITHUB_LINK_NOT_CONFIGURED: row("conflict", 409),
  // 403 when details.reason_code is a policy refusal: githubRefusalStatus.
  GITHUB_REFUSED: row("conflict", 409),
  GITHUB_UNAVAILABLE: row("outside", 502, true),
  IDEMPOTENCY_CONFLICT: row("conflict", 409),
  INSTALLATION_SUSPENDED: row("conflict", 409),
  INTERNAL_ERROR: row("internal", 500),
  INVITE_EXPIRED: row("not_found", 410),
  INVITE_USED: row("conflict", 409),
  LAST_ADMIN: row("conflict", 409),
  LAST_AGENT_ADMIN: row("conflict", 409),
  LAUNCH_FAILED: row("conflict", 409),
  LEASE_EXPIRED: row("conflict", 409),
  LINK_EXISTS: row("conflict", 409),
  LINK_TAKEN: row("conflict", 409),
  LINK_TEAM_MISMATCH: row("conflict", 409),
  LOGIN_LINK_REQUIRED: row("conflict", 409),
  MCP_SERVER_QUOTA_EXCEEDED: row("conflict", 409),
  MEMBER_DISABLED: row("conflict", 409),
  MEMORY_ACCESS_ABOVE_CEILING: row("invalid_request", 400),
  MEMORY_REVISION_CURRENT: row("conflict", 409),
  NOT_FOUND: row("not_found", 404),
  NOT_READY: row("unavailable", 503, true),
  NO_APPROVER: row("conflict", 409),
  // Written on a session event, never answered.
  NO_CAPACITY: row("unavailable", null),
  PAUSE_CANCELLED: row("conflict", null),
  PAUSE_COMMITTING: row("conflict", 409),
  PAYLOAD_TOO_LARGE: row("invalid_request", 413),
  PENDING_REQUESTS_OPEN: row("conflict", 409),
  PERMISSION_WAIT_ABOVE_LIMIT: row("invalid_request", 400),
  PRECONDITION_REQUIRED: row("conflict", 428),
  PULL_REQUEST_CLOSED: row("conflict", 409),
  PULL_REQUEST_MERGED: row("conflict", 409),
  PULL_REQUEST_MERGE_BLOCKED: row("conflict", 409),
  PULL_REQUEST_MISSING: row("conflict", 409),
  PUSH_NOT_PUSHED: row("conflict", 409),
  PUSH_REQUEST_DECIDED: row("conflict", 409),
  PUSH_REQUEST_OPEN: row("conflict", 409),
  PUSH_REQUEST_RESOLVED: row("conflict", 409),
  PUSH_SOURCE_MISSING: row("conflict", 409),
  RATE_LIMITED: row("limited", 429, true),
  RECOVERY_REQUIRED: row("conflict", 409),
  RELEASE_SPEC_UNAVAILABLE: row("conflict", 409),
  REQUEST_EXPIRED: row("conflict", 409),
  REQUEST_STALE: row("conflict", 409),
  REQUEST_TIMEOUT: row("unavailable", 408, true),
  REVISION_CONFLICT: row("conflict", 409),
  SCOPE_NOT_GRANTABLE: row("forbidden", 403),
  SECRET_ACK_REQUIRED: row("invalid_request", 400),
  SECRET_ENV_UNSUPPORTED: row("invalid_request", 400),
  SECRET_GRANT_ALL_FORBIDDEN: row("invalid_request", 400),
  SELF_PROTECTED: row("forbidden", 403),
  SESSION_CLOSED: row("conflict", 409),
  SESSION_CLOSING: row("conflict", 409),
  SESSION_PAUSED: row("conflict", 409),
  SESSION_RESUMING: row("conflict", 409),
  SESSION_STOPPED: row("conflict", 409),
  SLACK_APP_CREATING: row("conflict", 409),
  SLACK_APP_GONE: row("conflict", 409),
  SLACK_INSTALL_CONFLICT: row("conflict", 409),
  SLACK_INSTALL_DENIED: row("conflict", 409),
  SLACK_INSTALL_REJECTED: row("conflict", 409),
  SLACK_INSTALL_STATE_INVALID: row("conflict", 409),
  SLACK_LINK_NOT_CONFIGURED: row("conflict", 409),
  SLACK_NOT_INSTALLED: row("conflict", 409),
  SOURCE_DELETED: row("conflict", 409),
  // The worker gateway's: the caller's attempt is no longer the current one.
  STALE_EPOCH: row("conflict", 409),
  STORAGE_LIMIT_EXCEEDED: row("invalid_request", 413),
  TAKEOVER_REQUIRED: row("conflict", 409),
  TEAM_MANAGES_AGENTS: row("conflict", 409),
  TURN_NOT_STARTED: row("conflict", 409),
  UNAUTHORIZED: row("unauthenticated", 401),
  // The worker gateway answers 409 for a stored bundle that fails its check.
  UNSUPPORTED_CAPABILITY: row("invalid_request", 422),
  VARIABLE_NAME_INVALID: row("invalid_request", 400),
  VARIABLE_NAME_RESERVED: row("invalid_request", 400),
  VARIABLE_QUOTA_EXCEEDED: row("conflict", 409),
  VARIABLE_UNRESOLVED: row("conflict", 409),
  VARIABLE_VALUE_INVALID: row("invalid_request", 400),
  VARIABLE_VALUE_TOO_LARGE: row("invalid_request", 400),
  VERSION_MISMATCH: row("conflict", 412),
  WORKER_OWNERSHIP_LOST: row("conflict", null),
  WORKSPACE_QUOTA_EXCEEDED: row("limited", null),
};
