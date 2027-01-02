import {
  type ApiErrorCode,
  CSRF_HEADER_VALUE,
  type SessionScope,
} from "@werft-ai/contracts";
import { workspacePathOf } from "@werft-ai/contracts/console-menu";

// Prose the OpenAPI generator (openapi.ts) assembles into the document. Every
// statement here describes behavior enforced elsewhere; change it with the code.

/** What the generator knows about an operation when it writes error text. */
export type ErrorContext = {
  scope: SessionScope | undefined;
  // "service": the scope is judged after the request is read, not at the edge.
  scopeCheckedBy: "api" | "service";
  // "public": no credential; "session": a cookie session only.
  auth: "public" | "session" | "any";
  // A cookie-only route that no console screen calls yet.
  screenPending: boolean;
  // "always": every caller sends the CSRF header (login). "cookie": only a
  // cookie-authenticated caller does (every cookie mutation).
  csrf: "always" | "cookie" | "none";
  idempotencyKey: boolean;
  lastEventId: boolean;
  body: boolean;
  // The body has a `message` field, which carries its own size limit.
  message: boolean;
  // The body has an `expected_revision`.
  expectedRevision: boolean;
  query: boolean;
};

export const API_INFO_DESCRIPTION = `Werft is a self-hosted platform that makes it easy for companies to build, manage and run AI agents that work on their own. This document is generated from the definitions in apps/control-host/src/api/definitions and the Zod schemas in packages/contracts; do not edit it by hand.

## Authentication

There are two ways to call the API, and they are not interchangeable:

- **Servers and scripts** send an API key as an HTTP bearer token, \`Bearer <key>\` (\`bearerApiKey\`). The key is limited to the scopes it was issued with, and it never needs the CSRF header.
- **The web console** uses the browser session cookie that \`POST /v1/auth/login\` sets (\`cookieSession\`). What it may do follows the user's workspace role, and every request other than GET must send \`X-Requested-With: ${CSRF_HEADER_VALUE}\` and must not be cross-site (\`Sec-Fetch-Site\`, \`Origin\`); otherwise it answers \`403 FORBIDDEN\`.

An API key cannot manage agents, members, teams or API keys, list agents other than an agent key's own, list or stop sessions through the administration operations, read a session outside its share or take a session over: those operations answer it \`403 FORBIDDEN\`, whatever its scopes. A missing, malformed, unknown or revoked credential answers \`401 UNAUTHORIZED\`. These take no credential: \`/healthz\`, \`/readyz\` and \`/v1/openapi.json\`; signing in and joining, \`/v1/auth/setup-link/check\`, \`/v1/auth/bootstrap\`, \`/v1/auth/login-methods\`, \`/v1/auth/login\`, \`/v1/auth/providers/{id}/start\`, \`/v1/auth/providers/{id}/invite/start\`, \`/v1/auth/oidc/callback\`, \`/v1/auth/password-reset/check\`, \`/v1/auth/password-reset\`, \`/v1/invites/check\` and \`/v1/invites/accept\`; and the request URLs Slack calls, \`/v1/slack/events/{agent_id}\` and \`/v1/slack/interactions/{agent_id}\`, which check Slack's signature instead; and the webhook URL GitHub calls, \`/v1/github/webhook\`, which checks GitHub's signature instead.

## Scopes

Each operation names the one scope it requires, in its description and in its \`security\` requirement:

- \`sessions:read\`: read sessions, turns, events, pending requests, usage, limits and receipts.
- \`sessions:write\`: create sessions and send messages.
- \`sessions:approve\`: open pull requests and comment on them. Pending permission and question requests need it too, but only a signed-in person answers them: an API key gets \`403 FORBIDDEN\` with \`reason_code: web_session_required\`, whatever its scopes.
- \`sessions:control\`: interrupt, pause, resume and terminate.
- \`sessions:recover\`: record recovery decisions.

What a credential holds:

- An API key holds exactly the scopes it was issued with (\`scopes\` in \`POST /v1/api-keys\`). A key issued before scopes existed holds none and must be reissued.
- A cookie session holds the scopes of the user's workspace role: \`owner\` holds all five, \`member\` all but \`sessions:recover\`.
- A credential without the required scope answers \`403 FORBIDDEN\` before the body or the resource is read.

## Starting a session with an API key

1. Issue an agent key for the agent with \`sessions:write\` and \`sessions:read\`: in the console's API keys screen, or \`POST /v1/api-keys\` with \`kind: "agent"\` and its \`agent_id\`. A workspace owner or that agent's manager may.
2. \`GET /v1/usable-agents\` with that key lists its agent alone, once the key could start a session on it.
3. \`POST /v1/sessions\` with an \`Idempotency-Key\` and \`{"agent_id": "<id>", "message": "..."}\`. The agent's settings supply the connection, the model and the repository.
4. \`GET /v1/sessions/{id}\` follows it.

A personal key with \`sessions:write\` starts sessions too: \`GET /v1/usable-agents\` lists the agents its creator may start.

## Idempotency

Each command (any method but GET) says in its description whether \`Idempotency-Key\` is required or ignored. Where it is required, send 1–255 characters; a missing or invalid key answers \`400 BAD_REQUEST\`. The key is scoped to the caller, the operation and the target resource. Retrying with the same key and the same body returns the original status and body without running the command again; the same key with a different body answers \`409 IDEMPOTENCY_CONFLICT\`. After a timeout or a lost response, retry with the same key rather than a new one. Where it is ignored, nothing is replayed: a retry runs the command again, so reread the resource before retrying.

## Errors

Every error answers \`application/json\` with \`{"error": {"code", "message", "retryable", "request_id", "details"}}\` (\`ApiErrorResponse\`). Branch on \`code\`, not on \`message\`. \`retryable: true\` means the same request may succeed later unchanged (\`REQUEST_TIMEOUT\`, \`RATE_LIMITED\`, \`BACKEND_UNAVAILABLE\`, \`NOT_READY\`). Each response below lists its codes and when each one happens.

## Response headers

- \`X-Request-Id\`: on every response, a fresh id for this request; an error's \`request_id\` is the same value. Quote it when reporting a problem.
- \`Retry-After\`: seconds to wait, on \`429 RATE_LIMITED\` and on \`503 BACKEND_UNAVAILABLE\`.`;

export const SECURITY_SCHEME_DESCRIPTIONS = {
  bearerApiKey:
    "For servers and scripts: an API key sent as an HTTP bearer token, `Bearer <key>`. It holds exactly the scopes it was issued with; a key issued before scopes existed holds none. It never needs the CSRF header, and it cannot manage agents, members, teams or API keys. Issue one in the web console under My account > Personal API keys; each operation names the scope it needs.",
  cookieSession:
    "For the web console: the browser session cookie set by `POST /v1/auth/login`. It holds the scopes of the user's workspace role (`owner`: all; `member`: all but `sessions:recover`). Requests other than GET must also send `X-Requested-With: werft-web`.",
} as const;

export const IDEMPOTENCY_KEY_DESCRIPTION =
  "Required, 1–255 characters; a UUID per user intent works. A retry with the same key and the same body returns the original response and runs the command once; the same key with a different body answers `409 IDEMPOTENCY_CONFLICT`. A missing or invalid key answers `400 BAD_REQUEST`, after the body is read.";

export const LAST_EVENT_ID_DESCRIPTION =
  "The `id` of the last complete event received. Replay resumes strictly after it; omit it (or send it empty) to replay from the start. A malformed value answers `400 BAD_REQUEST`.";

export const RESPONSE_HEADERS = {
  RequestId: {
    description:
      "A fresh id for this request, on every response; an error body's `request_id` carries the same value.",
    schema: { type: "string", format: "uuid" },
  },
  RetryAfter: {
    description: "Seconds to wait before sending the same request again.",
    schema: { type: "integer", minimum: 1 },
  },
} as const;

type When = string | ((context: ErrorContext) => string);

function badRequest(context: ErrorContext): string {
  const causes = [
    context.body && "the body is not JSON or does not match the request schema",
    context.query && "a query parameter or the page cursor is invalid",
    context.idempotencyKey &&
      "the `Idempotency-Key` header is missing, empty or longer than 255 characters",
    context.lastEventId && "`Last-Event-ID` is malformed",
  ].filter(Boolean);
  return `The request is malformed: ${causes.join("; ")}. Fix the request before retrying.`;
}

function forbidden(context: ErrorContext): string {
  const causes: string[] = [];
  if (context.csrf === "always") {
    causes.push(
      `The request lacks \`X-Requested-With: ${CSRF_HEADER_VALUE}\` or is cross-site (\`Sec-Fetch-Site\`, \`Origin\`); every caller must send the header`,
    );
  } else if (context.csrf === "cookie") {
    causes.push(
      context.auth === "session"
        ? `CSRF: the request lacks \`X-Requested-With: ${CSRF_HEADER_VALUE}\` or is cross-site (\`Sec-Fetch-Site\`, \`Origin\`)`
        : `CSRF: a cookie-authenticated request lacks \`X-Requested-With: ${CSRF_HEADER_VALUE}\` or is cross-site (\`Sec-Fetch-Site\`, \`Origin\`); API-key requests never need the header`,
    );
  }
  if (context.auth === "session") {
    causes.push(
      "Credential: a signed-in web session is required (`details.reason_code` `web_session_required`)",
      "Permission: where the description names who may call it, the signed-in member is not one of them",
    );
  }
  // No web-session-only operation names a scope its role's session lacks.
  if (context.scope && context.auth !== "session") {
    causes.push(
      context.scopeCheckedBy === "service"
        ? `Scope: the credential does not hold \`${context.scope}\`, judged once the request is read`
        : `Scope: the credential does not hold \`${context.scope}\`, checked before the body or the resource is read`,
    );
  }
  return causes.length === 0 ? "" : `${causes.join(". ")}.`;
}

/** When each code happens, as the API produces it on any operation. */
export const ERROR_CODE_WHEN: Partial<Record<ApiErrorCode, When>> = {
  BAD_REQUEST: badRequest,
  UNAUTHORIZED: (context) =>
    context.auth === "public"
      ? "The submitted credentials were rejected."
      : "No credential, a malformed bearer token, an unknown or revoked API key, or a missing or expired session cookie.",
  FORBIDDEN: forbidden,
  NOT_FOUND:
    "The resource does not exist, its id is malformed, or it belongs to another owner. All three answer the same, so a response never reveals whether someone else's resource exists.",
  REQUEST_TIMEOUT: ({ idempotencyKey }) =>
    `The request body did not arrive in full within 15 seconds. The connection is closed; resend the request${idempotencyKey ? " (with the same `Idempotency-Key`)" : ""}.`,
  PAYLOAD_TOO_LARGE: ({ message }) =>
    `The body is larger than 64 KiB${message ? ", or `message` is longer than 32 KiB of UTF-8" : ""}. A body is read only up to its limit, sent in chunks or not, and the connection is then closed.`,
  STORAGE_LIMIT_EXCEEDED:
    "Accepting this message would exceed the installation's storage limit (`GET /v1/limits`). Retrying does not free space.",
  UNSUPPORTED_CAPABILITY:
    "This installation or the session's runtime cannot serve the request.",
  RATE_LIMITED: "Too many requests; wait for `Retry-After` and retry.",
  BACKEND_UNAVAILABLE: ({ idempotencyKey }) =>
    `Storage is unavailable or the request exceeded its 30-second deadline. Retry the same request${idempotencyKey ? ", with the same `Idempotency-Key`," : ""} after \`Retry-After\`.`,
  NOT_READY:
    "A readiness check failed; `error.details.check` names it (`database`, `schema` or `config`), or is `shutdown` while the process is shutting down.",
  CURSOR_EXPIRED:
    "The cursor fell outside retained history; reread the resource state and start a new stream. Reserved: alpha does not trim events.",
  IDEMPOTENCY_CONFLICT:
    "This `Idempotency-Key` was already used for this operation and resource with a different body. Use a new key for a new intent.",
  BOOTSTRAP_DONE: "An owner already exists; bootstrap runs once.",
  REVISION_CONFLICT: ({ expectedRevision }) =>
    expectedRevision
      ? "`expected_revision` is not the current `revision`. Read it again, check the intent still holds, and retry with the new revision."
      : "What the request acts on is no longer, or not yet, in a state that allows it. Read it again and check the intent still holds.",
  SESSION_PAUSED: "The session is pausing or paused; resume it first.",
  SESSION_RESUMING: "The session is resuming; wait for the resume receipt.",
  SESSION_STOPPED:
    "The session is stopping or stopped; resume it first. For a write to GitHub: an emergency stop or a revoked execution holds, so it was not done.",
  SESSION_CLOSED: "The session is closed and accepts no further commands.",
  SESSION_CLOSING:
    "The session is closing; wait for the close receipt. A close that cannot finish returns the session to `active`.",
  RECOVERY_REQUIRED:
    "The session needs a recovery decision first (`POST /v1/sessions/{id}/recovery-decisions`).",
  CHECKPOINT_UNAVAILABLE:
    "The session has no committed checkpoint that can serve this request.",
  REQUEST_EXPIRED:
    "The pending request was already answered, expired or closed.",
  REQUEST_STALE: "The request was made against state that has since moved on.",
  CONTROL_SUPERSEDED:
    "Something newer already took the place of this request; read the current state.",
  TURN_NOT_STARTED:
    "The target turn is still queued; there is nothing to interrupt yet.",
  PAUSE_COMMITTING:
    "The pause has already committed its stop and can no longer be cancelled; wait for it, then resume.",
  SOURCE_DELETED:
    "A Slack message the input or the session drew on was deleted, so no turn is made from it. A session stopped for it (attention SOURCE_DELETED) takes no input and does not resume; close is the only control left.",
  MEMORY_REVISION_CURRENT:
    "The revision is the memory file's current one; only an earlier revision's text can be erased.",
  ALREADY_EXISTS:
    "A resource with the same identity already exists; the operation names which field must be unique.",
  INVITE_USED: "The invite was already accepted and cannot be used again.",
  INVITE_EXPIRED:
    "The invite was revoked, replaced by a newer one, or has expired. Ask for a new invite.",
  LAST_OWNER:
    "The change would leave the workspace with no owner who can sign in.",
  LAST_AGENT_MANAGER:
    "The change would leave an agent with no manager: a managing team that nobody active is in or manages. `details.agent_ids`, when present, names the agents. Add a member or a manager to the team first.",
  LAST_TEAM_MANAGER:
    "The change would leave people in the team and nobody active who manages it. Make another of its members a manager first.",
  MANAGER_SUBJECT_INACTIVE:
    "The person is disabled, the team is deleted, or the naming found no enabled manager in the team (one named while it is asked may be missed: ask again). `details.reason_code` says which.",
  AGENT_HAS_MANAGER:
    "Someone administers the agent again, or its row is archived without being deleted. Read the list of agents no one administers again.",
  SELF_PROTECTED:
    "A manager cannot change their own role or disable or enable themselves; another manager does it.",
  MEMBER_DISABLED:
    "The membership is disabled. Enable it before changing the role.",
  ACCOUNT_DISABLED:
    "The account is suspended. Lift the suspension before changing the role or enabling the membership.",
  SCOPE_NOT_GRANTABLE: "The key asks for a scope its issuer does not hold now.",
  SLACK_NOT_INSTALLED:
    "The workspace has no verified Slack install for this team.",
  LINK_TEAM_MISMATCH:
    "The Slack account belongs to another Slack team than the workspace's install.",
  LINK_TAKEN: "The Slack account is already linked to another person.",
  LINK_EXISTS:
    "The caller already linked a different Slack account in this team; unlink it first.",
  AGENT_IDENTITY_TAKEN:
    "The Slack app and team are already pinned to another agent; revoke that identity first.",
  CREDENTIAL_REF_IN_USE:
    "Another agent identity already holds the credential name.",
  MCP_SERVER_QUOTA_EXCEEDED:
    "No longer returned: workspace MCP servers are not counted. A release before it refused a 65th server with it.",
  VERSION_MISMATCH:
    "`If-Match` names another version than the current one. Read it again and retry.",
  PRECONDITION_REQUIRED: "The write sent no `If-Match`.",
  DECISION_MODEL_REQUIRED:
    "The installation has no decision model (an enabled `openai_decisions` connection). Achievement rules, categories, types, judge settings and reviews stay read only until a workspace owner sets one up.",
  CREDENTIAL_UNBOUND:
    "A worker's call to a workspace MCP server with no usable connection is refused with it. Session and message requests no longer return it. Receipts from earlier releases may carry it.",
  AGENT_NOT_RUNNABLE:
    "The agent cannot run: `error.details.reason_code` is `agent_inactive` (the agent is paused or archived), `settings_unapproved` (the settings named never ran as the agent's own) or `agent_budget_zero` (the agent's monthly budget is 0, so it runs for no one until a workspace owner sets one; a session's next message and its resume answer this too). Earlier settings the agent once ran on still start a session while the agent is active. An active agent no one administers (`without_manager`) is not refused for that.",
  AGENT_SETTINGS_UNAVAILABLE:
    "The connection the agent's settings name is disabled or gone, or its model left the connection's list; choose a connection and a model it offers in the agent's settings and save. `error.details.reason_code` is `connection_missing` or `model_removed`. `settings_unreadable`: the settings were stored by a newer build and this build cannot read them (`details.settings_id`, and `details.unreadable` `policy_pins_unreadable` or `row_unreadable`); upgrade to a newer build, or restore earlier settings from the agent's change history.",
  LOGIN_LINK_REQUIRED:
    "The verified address has an account this external login cannot be joined to: it already has another account of this issuer, or, for an invite, the provider vouches for another address. Nothing is joined; sign in with the existing account, or ask an owner.",
  PUSH_SOURCE_MISSING:
    "Only in receipts of an earlier version: the session had nothing to push.",
  PUSH_REQUEST_OPEN:
    "Only in receipts of an earlier version: the session had an open push request to the same repository and branch.",
  PUSH_REQUEST_DECIDED:
    "The name `PUSH_REQUEST_RESOLVED` had before it was renamed; it appears in receipts written before.",
  PUSH_REQUEST_RESOLVED:
    "Only in receipts of an earlier version: the push request had already ended or been replaced.",
  CHECKPOINT_MOVED:
    "Only in receipts of an earlier version: the commit or checkpoint named no longer matched what the push request pinned.",
  CATALOG_MISMATCH:
    "The catalog no longer allows what the request depends on: the session's connection, model or repository.",
  PUSH_NOT_PUSHED:
    "The session has not pushed the branch; a pull request opens only from a branch it pushed.",
  PULL_REQUEST_MISSING: "The session has no such pull request.",
  PULL_REQUEST_MERGED:
    "The pull request was merged; a merged pull request is neither closed nor reopened.",
  PULL_REQUEST_MERGE_BLOCKED:
    "The pull request is not merged now. GitHub holds it while a required check is pending or failed, a review or conversation is open, it is a draft or it conflicts; Werft holds it when its base changed, it stands on another open pull request or it changes the settings of the secret check. Try again once that changes.",
  PULL_REQUEST_CLOSED:
    "The pull request was closed without being merged; reopen it before merging.",
  GITHUB_REFUSED:
    "The platform refused the GitHub work before asking GitHub, or GitHub refused the token it asked for. `error.details.reason_code` says why and `error.details.receipt_id` names the receipt of the refusal. A refusal the workspace or the agent's settings decided (`github_disabled`, `repository_not_allowed`, `feature_off`, `actions_off` (running workflows directly is off), `review_off` (approving reviews is off for the agent), `workflow_not_allowed`, `agent_ref_refused`, `pushed_ref_refused` (an agent has pushed to the branch or merged into it), `run_ref_unprovable`, `not_own_pull_request` (a close, as the session's own, of a pull request this session did not open)) is 403, and so is `agent_deleted` (the session's agent was deleted, so nothing is written to GitHub from it); one an owner fixes outside the agent's settings (`over_workspace_ceiling`, `app_required`, `app_permission_missing`, `github_host_unsupported`, `no_reviewer_app`, `github_settings_unsupported`) is 409. `merge_off` (merging is off in the agent's GitHub settings, the workspace ceiling or both; `error.details.off_in` says which) is 409 too, and is answered before GitHub is called.",
  GITHUB_APP_CONFLICT:
    "The App would clash with the workspace's other GitHub App. `error.details.reason_code` says how: `same_app` (the other role already holds this App; GitHub refuses an approval from the App that opened the pull request) or `no_author_app` (a reviewer App needs the author App first).",
  GITHUB_UNAVAILABLE:
    "GitHub did not give the App's installations or repositories. `error.details.reason_code` is `github_unavailable` (GitHub did not answer, answered 5xx, or rate-limited the App; try again later) or `github_app_auth_failed` (GitHub refused the App's JWT: the key was revoked or the App deleted; a retry does not help).",
  INSTALLATION_SUSPENDED:
    "GitHub has suspended the App installation the request named; an owner of that account resumes it on GitHub.",
  PENDING_REQUESTS_OPEN:
    "A request the parked turn waits on is neither answered nor expired yet.",
  MEMORY_ACCESS_ABOVE_CEILING:
    "The agent's memory setting would be above the workspace's ceiling, named in `error.details.ceiling`; pick that or less, or ask a workspace owner to raise the ceiling.",
  TEAM_MANAGES_AGENTS:
    "The team is still the managing team of live agents, named in `error.details.agent_ids`; give each another managing team first.",
  CONFIG_TOKEN_INVALID:
    "The workspace's Slack App Configuration Token cannot be used. `error.details.reason_code` is `not_set` (none stored), `rejected` (Slack refused it; paste another) or `needs_reentry` (Slack no longer takes the stored token, or a rotation's answer was lost; an owner pastes a new one).",
  SLACK_APP_CREATING:
    "The Slack app (the agent's, or the workspace's link app) is still being created. `error.details.uncertain: true` means Slack's answer was lost: a workspace owner checks api.slack.com/apps for an app made at that time, deletes it, then retries with `replace_uncertain: true`.",
  SLACK_APP_GONE:
    "Slack no longer has the agent's app: asked with the App Configuration Token of the Slack user who made the app, `apps.manifest.export` answered that it does not exist (e.g. it was deleted in Slack). `error.details` names the `slack_app_id` and Slack's `app_id`. Delete the app with `DELETE /v1/workspaces/{id}/slack/apps/{app_id}` and create it again.",
  AGENT_NOT_ACTIVE: "The agent is not published yet; publish it first.",
  SLACK_INSTALL_STATE_INVALID:
    "The install link's state cannot be used: `error.details.reason_code` is `not_found` (unknown or already spent), `expired`, or `workspace`, `actor`, `agent` or `app` (issued to another workspace, person or agent, or for an app the agent no longer has). Start the install again.",
  SLACK_INSTALL_DENIED:
    "Slack sent the owner back without approving (`error.details.slack_error`, e.g. `access_denied`). Start the install again to retry.",
  SLACK_INSTALL_REJECTED:
    "Slack's answer was not stored: `error.details.reason_code` is `app` or `team` (another app or Slack team than expected), `enterprise` (an org-wide install), `scope` (`error.details.missing_scopes` lists the bot scopes not granted) or `slack_error` (Slack refused; `error.details.slack_error`).",
  SLACK_INSTALL_CONFLICT:
    "This Slack app is already installed in that Slack team for another workspace.",
  SLACK_LINK_NOT_CONFIGURED:
    "Slack account linking cannot start: the workspace has no link app, nothing to make one with (no usable App Configuration Token) and no fallback OIDC app. `error.details.reason_code` is `config_token` or `no_console` (`store_off` does not occur: the API does not start without its master key, PLATFORM_SECRET_KEY). " +
    `Ask an owner to set it up in ${workspacePathOf("slack").en}.`,
  GITHUB_LINK_NOT_CONFIGURED:
    "GitHub account linking is not set up: `error.details.reason_code` is `no_author_app` (the workspace has no author GitHub App) or `github_oauth_unset` (the App's client id or client secret, or the console's origin, is missing). " +
    `Ask an owner to finish user linking in ${workspacePathOf("github").en}.`,
};

function when(
  code: ApiErrorCode,
  context: ErrorContext,
  notes: Partial<Record<ApiErrorCode, string>> | undefined,
): string {
  const generic = ERROR_CODE_WHEN[code];
  if (!generic) throw new Error(`No ERROR_CODE_WHEN entry for ${code}`);
  const text = typeof generic === "string" ? generic : generic(context);
  const note = notes?.[code];
  return [text, note].filter(Boolean).join(" ");
}

/**
 * One line per code: when that code is the answer. A note narrows the shared
 * sentence for one operation; it is appended, never a replacement.
 */
export function errorResponseDescription(
  codes: readonly ApiErrorCode[],
  context: ErrorContext,
  notes?: Partial<Record<ApiErrorCode, string>>,
): string {
  return codes
    .map((code) => `- \`${code}\`: ${when(code, context, notes)}`)
    .join("\n");
}

/** Who may call the operation and how it treats Idempotency-Key. */
export function accessNote(
  context: ErrorContext,
  method: "get" | "post" | "put" | "patch" | "delete",
): string {
  const cookieOnly = context.screenPending
    ? "console screen in preparation; until then call it from the sign-in session of a person with the owner right it needs (an exception); not for external callers"
    : "console only (cookie session); not for external callers";
  const who =
    context.auth === "session"
      ? context.scope
        ? `**Auth:** ${cookieOnly}; scope \`${context.scope}\`.`
        : `**Auth:** ${cookieOnly}; no scope.`
      : context.scope
        ? `**Scope:** \`${context.scope}\` (API key or cookie session).`
        : "**Auth:** public; no credential.";
  if (method === "get") return who;
  return `${who} **Idempotency-Key:** ${context.idempotencyKey ? "required" : "ignored"}.`;
}
