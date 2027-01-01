import {
  type AdminSubjectInactiveReason,
  type ApiErrorCode,
  COMPANY_ACCOUNT_OFF,
  MEMBER_REPLACED,
  MEMBER_SIGN_IN_REPLACED,
  type MemberReplaced,
} from "@werft-ai/contracts";
import type { RetryCase } from "@werft-ai/contracts/errors";
import { AppError, CodedError } from "@werft-ai/runtime-core";

// Adapters and the API reach the base classes through the platform.
export { AppError, CodedError };

/** The `reason_code` of an answer's details, when they carry one. */
export function reasonCodeOf(details: unknown): string | undefined {
  const reason = (details as { reason_code?: unknown } | null | undefined)
    ?.reason_code;
  return typeof reason === "string" ? reason : undefined;
}

// The service error every platform domain throws, not only sessions: the name is public surface of @werft-ai/platform.
export class SessionServiceError extends CodedError<ApiErrorCode> {
  constructor(
    code: ApiErrorCode,
    message: string,
    /** Sent as Retry-After; whether to retry at all is the error table's. */
    readonly retry?: { afterSeconds: number },
    readonly details: unknown = null,
    readonly retryCase?: RetryCase,
  ) {
    super(code, message, { reason: retryCase ?? reasonCodeOf(details) });
  }

  /** The same refusal, saying more in its details. */
  withDetails(more: object): SessionServiceError {
    return new SessionServiceError(
      this.code,
      this.message,
      this.retry,
      { ...(this.details as object | null), ...more },
      this.retryCase,
    );
  }
}

/**
 * The policy could not read the store it decides from: neither an allow nor
 * a refusal, so the caller is told to ask again (503, Retry-After). Carries
 * the storage error as its cause.
 */
export class AuthorizationUndecidedError extends SessionServiceError {
  constructor(cause: unknown) {
    super("BACKEND_UNAVAILABLE", "Storage is unavailable, retry later", {
      afterSeconds: 1,
    });
    this.cause = cause;
  }
}

export const NOT_FOUND = () =>
  new SessionServiceError("NOT_FOUND", "Resource not found");

/** The primary owner stays a live owner until they hand the role on. */
export const PRIMARY_OWNER = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "This person is the primary owner; transfer primary owner first",
    undefined,
    { reason_code: "primary_owner" },
  );

/** Whoever alone signs in with a password while that is closed keeps doing so. */
export const EMERGENCY_LOGIN = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "While password sign-in is closed, this person is the one who can still sign in with a password; open password sign-in first",
    undefined,
    { reason_code: "emergency_login" },
  );

/** Whom the company turned off comes back when it turns them on again. */
export const COMPANY_ACCOUNT = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "A sign-in provider says this person's account is off; turn it on there first",
    undefined,
    { reason_code: COMPANY_ACCOUNT_OFF },
  );

const replacedBy = (what: string, reason_code: MemberReplaced) => () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    `This person's ${what} belongs to a new account now, so this one stays off`,
    undefined,
    { reason_code },
  );
/** Their email, or a sign-in of theirs alone, went to a new account. */
export const REPLACED = {
  [MEMBER_REPLACED]: replacedBy("email", MEMBER_REPLACED),
  [MEMBER_SIGN_IN_REPLACED]: replacedBy(
    "company account",
    MEMBER_SIGN_IN_REPLACED,
  ),
};

export const ACTOR_INACTIVE = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
  );

export const SESSION_VIEW_ONLY = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "You can only view this session; start a new session to go on",
    undefined,
    { reason_code: "share_view_only" },
  );

// 403 rather than a state conflict: no retry or later request by the
// owner changes the answer, only the operator's restore does.
export const EXECUTION_REVOKED = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "An operator revoked this session's execution authority; it cannot run again until the operator restores it",
  );

// 403 as for a revocation: nothing the requester sends brings it back.
export const ADMIN_TERMINATED = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "An owner terminated this session, so it cannot be resumed; start a new session to carry on",
    undefined,
    { reason_code: "terminated" },
  );

export const WORKSPACE_RECLAIMING = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "The session's workspace is being reclaimed; retry the same request shortly",
    { afterSeconds: 10 },
  );

export const TEAM_NOT_FOUND = () =>
  new SessionServiceError("NOT_FOUND", "No team in this workspace has that id");

/**
 * Anyone but an owner names, as a managing team, only a team they are
 * in, and names no additional team at all.
 */
export const TEAM_NOT_ALLOWED = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The caller may not name that team here",
    undefined,
    { reason_code: "team_not_allowed" },
  );

/**
 * The change would leave these agents' managing team with no active member,
 * and so the agents with no manager through it.
 */
export const MANAGING_TEAM_EMPTIED = (agentIds: readonly string[]) =>
  new SessionServiceError(
    "LAST_AGENT_MANAGER",
    "No active member would be left in the managing team of these agents; add one first",
    undefined,
    { agent_ids: [...agentIds] },
  );

/**
 * A team that nobody active manages is no agent's managing team: the agent
 * would have no manager through it. A new agent has no id yet: its list is
 * empty.
 */
export const TEAM_WITHOUT_MANAGER = (agentIds: readonly string[]) =>
  new SessionServiceError(
    "LAST_AGENT_MANAGER",
    "Nobody manages that team; name a team manager first",
    undefined,
    { reason_code: "team_without_manager", agent_ids: [...agentIds] },
  );

/** People stay in the team, and one of them manages it. */
export const LAST_TEAM_MANAGER = () =>
  new SessionServiceError(
    "LAST_TEAM_MANAGER",
    "This is the team's last manager; make someone else in it a manager first",
  );

/** A disabled person, a deleted team, or a team the naming found no active manager in. */
export const MANAGER_SUBJECT_INACTIVE = (reason: AdminSubjectInactiveReason) =>
  new SessionServiceError(
    "MANAGER_SUBJECT_INACTIVE",
    "That person is disabled, or nobody active manages that team",
    undefined,
    { reason_code: reason },
  );

export const AGENT_HAS_MANAGER = () =>
  new SessionServiceError(
    "AGENT_HAS_MANAGER",
    "The agent is archived or someone administers it now",
  );

export const OUTRANKED = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The caller no longer holds this right",
    undefined,
    { reason_code: "role" },
  );

export const NO_LONGER_MANAGER = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The caller no longer holds agent.usage.manage",
    undefined,
    { reason_code: "role" },
  );

export const SECRET_STORE_OFF = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "The secret store is off: the API was started without PLATFORM_SECRET_KEY",
    undefined,
    { reason_code: "secret_store_off" },
  );
