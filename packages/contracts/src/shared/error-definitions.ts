import {
  AGENT_ONLY_ERROR_DEFINITIONS,
  type AgentTelling,
} from "./agent-error-rows.ts";
import { AGENT_TOOL_ERROR_DEFINITIONS } from "./agent-tool-rows.ts";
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
  /** What an agent is told of it; absent for a code none can meet. */
  readonly agent?: AgentTelling;
};

const row = (
  category: ErrorCategory,
  status: ErrorDefinition["status"],
  retryable = false,
): ErrorDefinition => ({ category, status, retryable });

/** A row an agent can meet too. */
const withAgent = <const Agent extends AgentTelling>(
  definition: ErrorDefinition,
  agent: Agent,
) => ({ ...definition, agent });

const API_ROWS = {
  ACCOUNT_DISABLED: row("conflict", 409),
  MANAGER_SUBJECT_INACTIVE: row("conflict", 409),
  AGENT_IDENTITY_TAKEN: row("conflict", 409),
  AGENT_NOT_ACTIVE: row("conflict", 409),
  AGENT_HAS_MANAGER: row("conflict", 409),
  AGENT_NOT_RUNNABLE: row("conflict", 409),
  AGENT_SETTINGS_UNAVAILABLE: row("conflict", 409),
  ALREADY_EXISTS: row("conflict", 409),
  BACKEND_UNAVAILABLE: withAgent(row("unavailable", 503, true), {
    type: "werft_unavailable",
    message:
      "Werft's own storage did not answer, so whether this is allowed could not be checked. Nothing was done, and no other service was asked.",
    next: ["retry_later"],
    actor: "werft",
  }),
  BAD_REQUEST: withAgent(row("invalid_request", 400), {
    type: "invalid_request",
    message: "Werft did not run this call: its input is wrong. {problem}",
    next: ["fix_call"],
    actor: "werft",
  }),
  BOOTSTRAP_DONE: row("conflict", 409),
  // The worker gateway's: a run that would spend past its budget.
  BUDGET_EXCEEDED: withAgent(row("forbidden", 403), {
    type: "budget",
    message:
      "Werft did not {action}: this agent's budget for the month is used up.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_budget",
    actor: "werft",
  }),
  CATALOG_MISMATCH: withAgent(row("conflict", 409), {
    type: "werft_setting",
    message:
      "Nothing was done: the repository is no longer registered in Werft as it was when this session started. GitHub was not asked.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_github",
    actor: "werft",
  }),
  CHECKPOINT_MOVED: row("conflict", 409),
  CHECKPOINT_UNAVAILABLE: row("conflict", 409),
  CONFIG_TOKEN_INVALID: row("conflict", 409),
  CONTROL_SUPERSEDED: row("conflict", 409),
  CREDENTIAL_REF_IN_USE: row("conflict", 409),
  CREDENTIAL_UNBOUND: row("conflict", 409),
  // Only the Slack channel search's own cursor; session events would answer 410.
  CURSOR_EXPIRED: row("invalid_request", 400),
  DECISION_MODEL_REQUIRED: row("conflict", 409),
  // Its narrower reasons have rows of their own: this one is left for a
  // refusal whose reason is not the agent's to know.
  FORBIDDEN: withAgent(row("forbidden", 403), {
    type: "cause_withheld",
    message:
      "Werft itself refused this, not another service. The reason cannot be told here.",
    next: ["stop"],
    actor: "werft",
    reason: "withheld",
  }),
  GITHUB_APP_CONFLICT: row("conflict", 409),
  GITHUB_LINK_NOT_CONFIGURED: row("conflict", 409),
  // 403 when details.reason_code is a policy refusal: githubRefusalStatus.
  // To an agent, only where GitHub itself was asked and said no.
  GITHUB_REFUSED: withAgent(row("conflict", 409), {
    type: "service_refused",
    message:
      "GitHub refused this with status {status}. Werft allowed it and sent it.",
    next: ["ask_person", "fix_call"],
    who: "github_admin",
    actor: "github",
  }),
  GITHUB_UNAVAILABLE: withAgent(row("outside", 502), {
    type: "service_no_answer",
    message:
      "Werft sent this to GitHub, and no answer came that says whether it was done.",
    next: ["check_first", "retry_later"],
    actor: "github",
    reason: "unknown",
  }),
  IDEMPOTENCY_CONFLICT: row("conflict", 409),
  INSTALLATION_SUSPENDED: row("conflict", 409),
  INTERNAL_ERROR: withAgent(row("internal", 500), {
    type: "unexpected_error",
    message:
      "An unexpected error inside Werft stopped this. Waiting may not put it right: if it comes again, whoever runs the Werft server has to look at it. Whether this was done is not known.",
    next: ["check_first", "retry_later"],
    actor: "werft",
    reason: "unknown",
  }),
  INVITE_EXPIRED: row("not_found", 410),
  INVITE_USED: row("conflict", 409),
  LAST_OWNER: row("conflict", 409),
  LAST_AGENT_MANAGER: row("conflict", 409),
  LAST_TEAM_MANAGER: row("conflict", 409),
  LAUNCH_FAILED: withAgent(row("conflict", 409), {
    type: "werft_unavailable",
    message:
      "The turn did not start: Werft could not start a worker for this session.",
    next: ["retry_later"],
    actor: "werft",
  }),
  LEASE_EXPIRED: withAgent(row("conflict", 409), {
    type: "invalid_request",
    message:
      "Werft did not take this call: another worker has this session now. Nothing was done.",
    next: ["stop"],
    actor: "werft",
  }),
  LINK_EXISTS: row("conflict", 409),
  LINK_TAKEN: row("conflict", 409),
  LINK_TEAM_MISMATCH: row("conflict", 409),
  LOGIN_LINK_REQUIRED: row("conflict", 409),
  MCP_SERVER_QUOTA_EXCEEDED: row("conflict", 409),
  MEMBER_DISABLED: row("conflict", 409),
  MEMORY_ACCESS_ABOVE_CEILING: row("invalid_request", 400),
  MEMORY_REVISION_CURRENT: row("conflict", 409),
  // The same for what is not there and what the caller may not know of.
  NOT_FOUND: withAgent(row("not_found", 404), {
    type: "invalid_request",
    message: "There is no {what} that can be used from here.",
    next: ["fix_call", "stop"],
    actor: "werft",
  }),
  NOT_READY: row("unavailable", 503, true),
  NO_APPROVER: withAgent(row("conflict", 409), {
    type: "person_decision",
    message:
      "This needs a person's approval, and nobody who may give it can be asked here, so it was not done.",
    next: ["ask_person"],
    who: "approver",
    actor: "werft",
  }),
  // Written on a session event, never answered.
  NO_CAPACITY: withAgent(row("unavailable", null), {
    type: "werft_unavailable",
    message:
      "The turn did not start: no server had room for this session in time.",
    next: ["retry_later"],
    actor: "werft",
  }),
  PAUSE_CANCELLED: row("conflict", null),
  PAUSE_COMMITTING: row("conflict", 409),
  PAYLOAD_TOO_LARGE: row("invalid_request", 413),
  PENDING_REQUESTS_OPEN: row("conflict", 409),
  PRECONDITION_REQUIRED: row("conflict", 428),
  PULL_REQUEST_CLOSED: withAgent(row("conflict", 409), {
    type: "invalid_request",
    message:
      "Nothing was merged: the pull request was closed without being merged. It has to be opened again first.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  PULL_REQUEST_MERGED: withAgent(row("conflict", 409), {
    type: "invalid_request",
    message:
      "The pull request is already merged, so it can be neither closed nor opened again.",
    next: ["stop"],
    actor: "werft",
  }),
  PULL_REQUEST_MERGE_BLOCKED: withAgent(row("conflict", 409), {
    type: "service_refused",
    message: "GitHub did not merge the pull request. {why}",
    next: ["ask_person", "fix_call", "retry_later"],
    who: "reviewer",
    actor: "github",
  }),
  PULL_REQUEST_MISSING: withAgent(row("conflict", 409), {
    type: "invalid_request",
    message:
      "Nothing was done: there is no pull request of that number that this call can act on. One that another task opened is taken over with open_pull_request, its branch as `head`.",
    next: ["fix_call", "ask_person"],
    who: "requester",
  }),
  PUSH_NOT_PUSHED: withAgent(row("conflict", 409), {
    type: "invalid_request",
    message:
      "No pull request was opened: this session has not pushed that branch. Push it with git push, then call again.",
    next: ["fix_call"],
    actor: "werft",
  }),
  PUSH_REQUEST_DECIDED: row("conflict", 409),
  PUSH_REQUEST_OPEN: row("conflict", 409),
  PUSH_REQUEST_RESOLVED: row("conflict", 409),
  PUSH_SOURCE_MISSING: row("conflict", 409),
  RATE_LIMITED: withAgent(row("limited", 429, true), {
    type: "rate_limit",
    message:
      "{service} did not take this: it limits how many requests it takes, and the limit is reached. Nothing was done.",
    next: ["retry_later"],
    actor: "service",
  }),
  RECOVERY_REQUIRED: withAgent(row("conflict", 409), {
    type: "cause_unknown",
    message:
      "The turn ended with no record of how: what it had done until then may stand.",
    next: ["check_first"],
    actor: "werft",
    reason: "unknown",
  }),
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
  SESSION_STOPPED: withAgent(row("conflict", 409), {
    type: "person_decision",
    message:
      "Werft did not do this: a person stopped this session. It can be asked for again once the session can be used again.",
    next: ["ask_person"],
    who: "requester",
    actor: "person",
  }),
  SLACK_APP_CREATING: row("conflict", 409),
  SLACK_APP_GONE: row("conflict", 409),
  SLACK_INSTALL_CONFLICT: row("conflict", 409),
  SLACK_INSTALL_DENIED: row("conflict", 409),
  SLACK_INSTALL_REJECTED: row("conflict", 409),
  SLACK_INSTALL_STATE_INVALID: row("conflict", 409),
  SLACK_LINK_NOT_CONFIGURED: row("conflict", 409),
  SLACK_NOT_INSTALLED: row("conflict", 409),
  SOURCE_DELETED: withAgent(row("conflict", 409), {
    type: "person_decision",
    message:
      "The turn was not run: the message that asked for it was deleted first.",
    next: ["stop"],
    actor: "person",
  }),
  // The worker gateway's: the caller's attempt is no longer the current one.
  STALE_EPOCH: withAgent(row("conflict", 409), {
    type: "invalid_request",
    message:
      "Werft did not take this request: what asked no longer runs for this session. Nothing was done.",
    next: ["stop"],
    actor: "werft",
  }),
  STORAGE_LIMIT_EXCEEDED: row("invalid_request", 413),
  TEAM_MANAGES_AGENTS: row("conflict", 409),
  TOOL_CALL_LIMIT: withAgent(row("limited", null), {
    type: "werft_rule",
    message:
      "The turn was ended before its answer, because it made as many tool calls as one turn may. What it had done until then stands.",
    next: ["check_first"],
    actor: "werft",
  }),
  TURN_NOT_STARTED: row("conflict", 409),
  UNAUTHORIZED: row("unauthenticated", 401),
  // The worker gateway answers 409 for a stored bundle that fails its check.
  UNSUPPORTED_CAPABILITY: row("invalid_request", 422),
  VARIABLE_UNRESOLVED: row("conflict", 409),
  VERSION_MISMATCH: row("conflict", 412),
  WORKER_OWNERSHIP_LOST: row("conflict", null),
  WORKSPACE_QUOTA_EXCEEDED: withAgent(row("limited", null), {
    type: "budget",
    message:
      "The turn did not go on: the workspace reached the most its model use may cost for now.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_limits",
    actor: "werft",
  }),
} satisfies Record<ApiErrorCode, ErrorDefinition>;

/** Every API error code, once: its kind, its HTTP status and its retry. */
export const API_ERROR_DEFINITIONS: Readonly<
  Record<ApiErrorCode, ErrorDefinition>
> = API_ROWS;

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
  PROVIDER_BUSY: withAgent(row("outside", null, true), {
    type: "rate_limit",
    message:
      "The model provider had no room for the model call and turned it back, so your last turn ended without an answer.",
    next: ["retry_later"],
    actor: "service",
  }),
  PROVIDER_FAILED: withAgent(row("outside", null), {
    type: "service_no_answer",
    message: "The model provider failed the call, so there was no answer.",
    next: ["retry_later"],
    actor: "service",
    reason: "unknown",
  }),
  PROVIDER_INTERRUPTED: withAgent(row("outside", null, true), {
    type: "service_no_answer",
    message:
      "The model provider's answer broke off before its end. What the turn had done until then stands.",
    next: ["check_first"],
    actor: "service",
  }),
  PROVIDER_REFUSED: withAgent(row("outside", null), {
    type: "werft_setting",
    message:
      "The model provider refused the call with the model connection's key, so there was no answer. Its key, permission or payment has to be put right.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_models",
    actor: "service",
  }),
  PROVIDER_UNREACHED: withAgent(row("outside", null, true), {
    type: "network_error",
    message: "The model provider could not be reached, so there was no answer.",
    next: ["retry_later"],
    reason: "unknown",
  }),
} satisfies Record<string, ErrorDefinition>;

export type InternalErrorCode = keyof typeof INTERNAL_ERROR_DEFINITIONS;
export type ProviderErrorCode = keyof typeof PROVIDER_ERROR_DEFINITIONS;
type AgentOnlyErrorCode =
  | keyof typeof AGENT_ONLY_ERROR_DEFINITIONS
  | keyof typeof AGENT_TOOL_ERROR_DEFINITIONS;
export type ErrorCode =
  | ApiErrorCode
  | InternalErrorCode
  | ProviderErrorCode
  | AgentOnlyErrorCode;

const ROWS = {
  ...API_ROWS,
  ...INTERNAL_ERROR_DEFINITIONS,
  ...PROVIDER_ERROR_DEFINITIONS,
  ...AGENT_ONLY_ERROR_DEFINITIONS,
  ...AGENT_TOOL_ERROR_DEFINITIONS,
};
type Rows = typeof ROWS;

/** The codes with words for an agent, and those words. */
export type AgentErrorRows = {
  [Code in keyof Rows as Rows[Code] extends { agent: AgentTelling }
    ? Code
    : never]: Rows[Code] extends { agent: infer Agent extends AgentTelling }
    ? Agent
    : never;
};
export type AgentErrorCode = keyof AgentErrorRows;

/** Every error code there is. A log's, a trace's and a turn's is one of these. */
export const ERROR_DEFINITIONS: Readonly<Record<ErrorCode, ErrorDefinition>> =
  ROWS;

export const agentTellingOf = (code: AgentErrorCode): AgentTelling =>
  ROWS[code].agent;

export const isAgentErrorCode = (code: unknown): code is AgentErrorCode =>
  isErrorCode(code) && ERROR_DEFINITIONS[code].agent !== undefined;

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
