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
  /** What a retry is worth, unless the reason is one `retryableOf` names. */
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
  MANAGER_SUBJECT_INACTIVE: row("conflict", 409),
  AGENT_IDENTITY_TAKEN: row("conflict", 409),
  AGENT_NOT_ACTIVE: row("conflict", 409),
  AGENT_HAS_MANAGER: row("conflict", 409),
  AGENT_NOT_RUNNABLE: row("conflict", 409),
  AGENT_SETTINGS_UNAVAILABLE: row("conflict", 409),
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
  FORBIDDEN: row("forbidden", 403),
  GITHUB_APP_CONFLICT: row("conflict", 409),
  GITHUB_LINK_NOT_CONFIGURED: row("conflict", 409),
  // 403 when details.reason_code is a policy refusal: githubRefusalStatus.
  GITHUB_REFUSED: row("conflict", 409),
  GITHUB_UNAVAILABLE: row("outside", 502),
  IDEMPOTENCY_CONFLICT: row("conflict", 409),
  INSTALLATION_SUSPENDED: row("conflict", 409),
  INTERNAL_ERROR: row("internal", 500),
  INVITE_EXPIRED: row("not_found", 410),
  INVITE_USED: row("conflict", 409),
  LAST_OWNER: row("conflict", 409),
  LAST_AGENT_MANAGER: row("conflict", 409),
  LAST_TEAM_MANAGER: row("conflict", 409),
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
  REQUEST_EXPIRED: row("conflict", 409),
  REQUEST_STALE: row("conflict", 409),
  REQUEST_TIMEOUT: row("unavailable", 408, true),
  REVISION_CONFLICT: row("conflict", 409),
  SCOPE_NOT_GRANTABLE: row("forbidden", 403),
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
  TEAM_MANAGES_AGENTS: row("conflict", 409),
  TURN_NOT_STARTED: row("conflict", 409),
  UNAUTHORIZED: row("unauthenticated", 401),
  // The worker gateway answers 409 for a stored bundle that fails its check.
  UNSUPPORTED_CAPABILITY: row("invalid_request", 422),
  VARIABLE_UNRESOLVED: row("conflict", 409),
  VERSION_MISMATCH: row("conflict", 412),
  WORKER_OWNERSHIP_LOST: row("conflict", null),
  WORKSPACE_QUOTA_EXCEEDED: row("limited", null),
};

/**
 * Why the platform's own work failed, for the log, a trace and a turn: never
 * an API answer's code, which stays one of those above.
 */
const INTERNAL_ERROR_DEFINITIONS = {
  // Kept files that do not read back as what was written.
  CHECKPOINT_DAMAGED: row("internal", null),
  EXECUTION_BACKEND_FAILED: row("outside", null, true),
  EXECUTION_BACKEND_TIMEOUT: row("outside", null, true),
  EXECUTION_CONFLICT: row("conflict", null),
  EXECUTION_UNSUPPORTED: row("invalid_request", null),
  EXTENSION_INVALID: row("invalid_request", null),
  INCOMPATIBLE_CHECKPOINT: row("conflict", null),
  ISOLATION_FAILED: row("internal", null),
  KEY_SERVICE_FAILED: row("outside", null, true),
  MASTER_KEY_REFUSED: row("invalid_request", null),
  RELEASE_UNIDENTIFIED: row("internal", null),
  REMOTE_BASE_REFUSED: row("outside", null),
  ROUTINE_TRANSITION_REFUSED: row("conflict", null),
  RUNTIME_UNAVAILABLE: row("unavailable", null),
  WORKSPACE_STORAGE_FAILED: row("internal", null),
} satisfies Record<string, ErrorDefinition>;

/** How a model provider failed a call: `providerErrorCodeOf` picks one. */
const PROVIDER_ERROR_DEFINITIONS = {
  PROVIDER_BUSY: row("outside", null, true),
  PROVIDER_FAILED: row("outside", null),
  PROVIDER_INTERRUPTED: row("outside", null, true),
  PROVIDER_REFUSED: row("outside", null),
  PROVIDER_UNREACHED: row("outside", null, true),
} satisfies Record<string, ErrorDefinition>;

export type InternalErrorCode = keyof typeof INTERNAL_ERROR_DEFINITIONS;
export type ProviderErrorCode = keyof typeof PROVIDER_ERROR_DEFINITIONS;
export type ErrorCode = ApiErrorCode | InternalErrorCode | ProviderErrorCode;

/** Every error code there is. A log's, a trace's and a turn's is one of these. */
export const ERROR_DEFINITIONS: Readonly<Record<ErrorCode, ErrorDefinition>> = {
  ...API_ERROR_DEFINITIONS,
  ...INTERNAL_ERROR_DEFINITIONS,
  ...PROVIDER_ERROR_DEFINITIONS,
};

export const isErrorCode = (code: unknown): code is ErrorCode =>
  typeof code === "string" && Object.hasOwn(ERROR_DEFINITIONS, code);

/**
 * Where a code's reason changes what a retry is worth. A key is the answer's
 * `details.reason_code`, or the name a place gives its case (`RetryCase`)
 * when the answer says no reason: a case is never sent, so naming one tells a
 * caller nothing about the installation that the message does not.
 */
const RETRY_EXCEPTIONS = {
  BACKEND_UNAVAILABLE: {
    // Reasons an answer carries: a person or a setting has to change first.
    archived_calls_lost: false,
    archived_events_lost: false,
    console_origin_unset: false,
    endpoint_unreachable: false,
    events_url_unset: false,
    github_api_base: false,
    github_refused: false,
    judge_unavailable: false,
    mcp_failed: false,
    mcp_route_unserved: false,
    mcp_unreachable: false,
    secret_store_off: false,
    // An install's state is spent before Slack is asked.
    slack_no_answer: false,
    slack_refused: false,
    store_failed: false,
    // Cases.
    address_unresolved: false,
    // An egress listener's 503 that is its answer: the proxy asks again only
    // on one that says it could not decide.
    egress_decided: false,
    // GitHub's one-time code is spent, so the same request cannot finish.
    github_code_spent: false,
    // A write GitHub did not take is on its receipt; sending it again makes
    // another.
    github_write_not_taken: false,
    installation_hosts_need_person: false,
    models_not_listed: false,
    object_store_unset: false,
    routine_instructions_moved: false,
    slack_lookup_unset: false,
    // Slack refused for now, with the reason of any refusal of its.
    slack_rate_limited: true,
    slack_sign_in_unset: false,
    workspace_missing: false,
  },
  KEY_SERVICE_FAILED: {
    // An answer that says no, as opposed to no answer.
    key_disabled: false,
    key_missing: false,
    no_permission: false,
    refused: false,
  },
  NOT_FOUND: {
    // A worker asks for a session again until one waits.
    no_session: true,
    waits_for_session: true,
  },
  NOT_READY: {
    signing_keys_unavailable: false,
  },
} as const satisfies Partial<Record<ErrorCode, Record<string, boolean>>>;

export type RetryCase = {
  [Code in keyof typeof RETRY_EXCEPTIONS]: keyof (typeof RETRY_EXCEPTIONS)[Code];
}[keyof typeof RETRY_EXCEPTIONS];

/** Whether the same request may succeed later, unchanged. Only this decides it. */
export function retryableOf(code: ErrorCode, reason?: string): boolean {
  const exceptions: Readonly<Record<string, boolean>> | undefined =
    code in RETRY_EXCEPTIONS
      ? RETRY_EXCEPTIONS[code as keyof typeof RETRY_EXCEPTIONS]
      : undefined;
  return reason !== undefined &&
    exceptions !== undefined &&
    Object.hasOwn(exceptions, reason)
    ? (exceptions[reason] as boolean)
    : ERROR_DEFINITIONS[code].retryable;
}
