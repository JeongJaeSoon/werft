import { z } from "zod";

export const API_ERROR_CODE_VALUES = [
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "BOOTSTRAP_DONE",
  "NOT_FOUND",
  "PAYLOAD_TOO_LARGE",
  "REQUEST_TIMEOUT",
  "UNSUPPORTED_CAPABILITY",
  "RATE_LIMITED",
  // The installation's retained-content budget is spent; retrying does not
  // free any of it.
  "STORAGE_LIMIT_EXCEEDED",
  // A turn the engine ended because the session's cost budget ran out while
  // it was running.
  "BUDGET_EXCEEDED",
  "WORKSPACE_QUOTA_EXCEEDED",
  "INTERNAL_ERROR",
  "REVISION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  // An agent's memory file keeps its current revision's text: only an earlier
  // revision's is erased.
  "MEMORY_REVISION_CURRENT",
  "REQUEST_EXPIRED",
  "REQUEST_STALE",
  // A tool permission or question that no one may answer where its session
  // was asked: refused at registration rather than left to expire.
  "NO_APPROVER",
  "SESSION_PAUSED",
  "SESSION_RESUMING",
  "SESSION_CLOSED",
  // Still draining towards closed, and could yet fall back to active.
  "SESSION_CLOSING",
  "SESSION_STOPPED",
  "RECOVERY_REQUIRED",
  "CHECKPOINT_UNAVAILABLE",
  "PAUSE_COMMITTING",
  "PAUSE_CANCELLED",
  "CONTROL_SUPERSEDED",
  "TURN_NOT_STARTED",
  "BACKEND_UNAVAILABLE",
  "LAUNCH_FAILED",
  // No node had room for the session's worker in time; the queued input
  // failed and the session waits for its next one.
  "NO_CAPACITY",
  // The worker running the turn lost its lease and stopped by itself; the
  // turn failed and the session goes on from its last checkpoint with the
  // next input. Nothing runs the turn again by itself.
  "WORKER_OWNERSHIP_LOST",
  // The session's connection, model or repository is no longer in the
  // catalog, so no worker may run it until an operator restores it.
  "CATALOG_MISMATCH",
  // The person who asked for the session was offboarded; it takes no input
  // until an owner takes it over.
  "TAKEOVER_REQUIRED",
  // A Slack message the input or the session drew on was deleted there: no
  // turn is made from it, and a session stopped for it takes no input and
  // does not resume; only a close ends it.
  "SOURCE_DELETED",
  // Linking a Slack account: the workspace has no verified Slack
  // install, the account is from another Slack team, it is linked to someone
  // else, or the caller already linked a different account in that team.
  "SLACK_NOT_INSTALLED",
  "LINK_TEAM_MISMATCH",
  "LINK_TAKEN",
  "LINK_EXISTS",
  // The Slack app is already pinned to another agent.
  "AGENT_IDENTITY_TAKEN",
  // Slack apps: the workspace's App Configuration Token is unset
  // or Slack no longer takes it; an app for the agent is being created, or
  // its creation's answer was lost; Slack no longer has the app the platform
  // recorded; the agent has no active release yet.
  "CONFIG_TOKEN_INVALID",
  "SLACK_APP_CREATING",
  "SLACK_APP_GONE",
  "AGENT_NOT_ACTIVE",
  // Installing an agent's Slack app: the install link's state is unknown,
  // spent, expired or another's; Slack sent the admin back with an error;
  // Slack's answer is not the expected app, team or scopes; the app is
  // already installed in that team for another workspace.
  "SLACK_INSTALL_STATE_INVALID",
  "SLACK_INSTALL_DENIED",
  "SLACK_INSTALL_REJECTED",
  "SLACK_INSTALL_CONFLICT",
  // Linking a Slack account: the workspace has no link app, no usable
  // config token to make one with, and no hand-made OIDC app to fall back on.
  "SLACK_LINK_NOT_CONFIGURED",
  // Linking a GitHub account: the workspace lacks an author App, its client
  // id, the OAuth client secret, or the console's origin for the callback.
  "GITHUB_LINK_NOT_CONFIGURED",
  // An invite that was revoked, replaced by a newer one, or has expired.
  "INVITE_EXPIRED",
  "INVITE_USED",
  // The change would leave the workspace with no live admin.
  "LAST_ADMIN",
  // Removing the last person or team that administers an agent.
  "LAST_AGENT_ADMIN",
  // Naming an admin of an agent no one administers: a disabled person, or a
  // team that is deleted or has no active member, would leave it so.
  "ADMIN_SUBJECT_INACTIVE",
  // Naming an admin from the ownerless list for an agent that is archived or
  // that someone administers again.
  "AGENT_NOT_OWNERLESS",
  // A manager changing their own role or access.
  "SELF_PROTECTED",
  // A role change for a member whose membership is disabled.
  "MEMBER_DISABLED",
  // A role change or membership enable for a suspended account: only lifting
  // the suspension brings the person back.
  "ACCOUNT_DISABLED",
  // A key asked for more than its issuer holds now.
  "SCOPE_NOT_GRANTABLE",
  // A release names a credential its agent has no live binding for: at
  // activation, and again when a session starts.
  "CREDENTIAL_UNBOUND",
  // A new session named an agent that is paused or archived, or a release
  // that was never approved (details.reason_code says which).
  "AGENT_NOT_RUNNABLE",
  // An agent identity holds the credential name, or the name is bound to an
  // agent an identity would take it from.
  "CREDENTIAL_REF_IN_USE",
  // An external login whose verified address already has an account: it is
  // never joined by email, the owner links it after signing in.
  "LOGIN_LINK_REQUIRED",
  // A release whose spec no longer runs here: it has none, or its connection
  // was disabled or its model taken off the connection's list. It has to be
  // released again before it can run.
  "RELEASE_SPEC_UNAVAILABLE",
  "ALREADY_EXISTS",
  "NOT_READY",
  "CURSOR_EXPIRED",
  "LEASE_EXPIRED",
  "STALE_EPOCH",
  // Push requests: the session has no repository or checkpoint to push,
  // another request is still open, the request was already decided, or the
  // session checkpointed again after the request pinned its commit.
  "PUSH_SOURCE_MISSING",
  "PUSH_REQUEST_OPEN",
  "PUSH_REQUEST_RESOLVED",
  // PUSH_REQUEST_RESOLVED in receipts written before the rename.
  "PUSH_REQUEST_DECIDED",
  "CHECKPOINT_MOVED",
  // Pull requests: the push request has not reached `pushed`, or no pull
  // request was opened from it yet.
  "PUSH_NOT_PUSHED",
  "PULL_REQUEST_MISSING",
  // Closing or reopening a pull request that was merged.
  "PULL_REQUEST_MERGED",
  // Merging: GitHub will not merge the pull request now (checks, reviews,
  // conversations, conflicts, draft); try again once that changes.
  "PULL_REQUEST_MERGE_BLOCKED",
  "PULL_REQUEST_CLOSED",
  // The platform refused a GitHub token before asking GitHub;
  // `details.reason_code` is one of GITHUB_REFUSAL_VALUES, or of
  // REPOSITORY_ATTACH_REFUSAL_VALUES from `attach_repository`.
  "GITHUB_REFUSED",
  // A GitHub App registration that would clash with the workspace's other
  // App; `details.reason_code` is one of GITHUB_APP_CONFLICT_VALUES.
  "GITHUB_APP_CONFLICT",
  // GitHub did not give an App's installations or repositories;
  // `details.reason_code` is one of GITHUB_UNAVAILABLE_VALUES.
  "GITHUB_UNAVAILABLE",
  // GitHub has suspended the App installation a request named.
  "INSTALLATION_SUSPENDED",
  // A resume of a session parked on its requests while one of them is
  // neither answered nor expired.
  "PENDING_REQUESTS_OPEN",
  // A session asked to wait on its requests longer than the installation allows.
  "PERMISSION_WAIT_ABOVE_LIMIT",
  // An agent's memory setting above its workspace's ceiling;
  // `details.ceiling` is the ceiling.
  "MEMORY_ACCESS_ABOVE_CEILING",
  // Archiving a team that is still an agent's managing team;
  // `details.agent_ids` names those agents.
  "TEAM_MANAGES_AGENTS",
  // User variables. A name that is not an upper-case variable name, or one the
  // platform sets itself; a value with NUL or invalid UTF-8, or over the byte
  // limit.
  "VARIABLE_NAME_INVALID",
  "VARIABLE_NAME_RESERVED",
  "VARIABLE_VALUE_INVALID",
  "VARIABLE_VALUE_TOO_LARGE",
  // The workspace or agent holds its limit of variables.
  "VARIABLE_QUOTA_EXCEEDED",
  // The workspace holds its limit of its own MCP servers.
  "MCP_SERVER_QUOTA_EXCEEDED",
  // A card names a variable the session cannot get; the response carries no
  // name, only the administrator's contact.
  "VARIABLE_UNRESOLVED",
  // A secret asked for engine delivery without the exposure acknowledged, was
  // granted to every agent, or was set before any runtime can carry one.
  "SECRET_ACK_REQUIRED",
  "SECRET_GRANT_ALL_FORBIDDEN",
  "SECRET_ENV_UNSUPPORTED",
  // A write whose If-Match names another version than the current one, and a
  // write that sent no If-Match or If-None-Match at all.
  "VERSION_MISMATCH",
  "PRECONDITION_REQUIRED",
  // An achievement write while the installation has no decision model (an
  // enabled openai_decisions connection).
  "DECISION_MODEL_REQUIRED",
  // A route kept only to tell old callers it is gone for good (410).
  "ENDPOINT_RETIRED",
] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODE_VALUES);
export const apiErrorSchema = z
  .object({
    code: apiErrorCodeSchema,
    message: z.string().min(1),
    retryable: z.boolean(),
    request_id: z.string().min(1),
    details: z.unknown().nullable(),
  })
  .strict();
export const apiErrorResponseSchema = z
  .object({ error: apiErrorSchema })
  .strict();

/**
 * `details` of a 400 BAD_REQUEST for a body its schema refuses: each field
 * at fault, as a dotted path from the body's root (`""` for the body
 * itself, `items.0.id` inside an array), and why.
 */
export const requestBodyInvalidDetailsSchema = z
  .object({
    issues: z.array(
      z
        .object({
          path: z.string(),
          message: z.string().min(1),
          // Set when a schema names its refusal, so a client can word it.
          code: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;
export type RequestBodyInvalidDetails = z.infer<
  typeof requestBodyInvalidDetailsSchema
>;
