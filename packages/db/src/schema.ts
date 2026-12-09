import {
  ACHIEVEMENT_EVIDENCE_KIND_VALUES,
  ACHIEVEMENT_JUDGE_BACKEND_VALUES,
  ACHIEVEMENT_JUDGMENT_ERROR_VALUES,
  ACHIEVEMENT_JUDGMENT_STATUS_VALUES,
  ACHIEVEMENT_JUDGMENT_TRIGGER_VALUES,
  ACHIEVEMENT_REVIEW_STATE_VALUES,
  ACHIEVEMENT_RULE_JUDGE_VALUES,
  ACTOR_KIND_VALUES,
  type AccessAxis,
  type AccessGranted,
  type AccessRule,
  ADMISSION_STATE_VALUES,
  AGENT_DESCRIPTION_MAX_LENGTH,
  AGENT_IDENTITY_PROVIDER_VALUES,
  AGENT_IDENTITY_STATUS_VALUES,
  AGENT_PULL_REQUEST_FORMATTING_VALUES,
  AGENT_STATUS_VALUES,
  AUDIENCE_KIND_VALUES,
  AUTH_ATTEMPT_KIND_VALUES,
  AUTHORIZATION_OUTCOME_VALUES,
  AUTO_REVIEWED_EVIDENCE_KIND_VALUES,
  type AuthAttemptKind,
  type AuthorizationAction,
  BINDING_LISTEN_VALUES,
  BINDING_MODE_VALUES,
  BOUNDARY_STOP_REASON_VALUES,
  type BoundaryStopReason,
  BUDGET_LIMIT_SUBJECT_VALUES,
  BUDGET_OWNER_KIND_VALUES,
  BUDGET_RESERVATION_STATE_VALUES,
  BUDGET_ROOT_KIND_VALUES,
  BUDGET_UNKNOWN_RESOLUTION_VALUES,
  type BudgetAccountId,
  type BudgetLimitSubject,
  type BudgetOwnerKind,
  type BudgetReservationState,
  type BudgetRootKind,
  type BudgetUnknownResolution,
  CHANNEL_SUMMARY_LINE_TEXT_MAX,
  CONVERSATION_CALL_CLASS_VALUES,
  CONVERSATION_CALL_REFUSED_BY_VALUES,
  CONVERSATION_CALL_STATE_VALUES,
  CONVERSATION_CHANNEL_STATE_VALUES,
  CONVERSATION_INPUT_SLACK_MIRROR_VALUES,
  CONVERSATION_KIND_VALUES,
  CONVERSATION_ROLLOUT_VALUES,
  CONVERSATION_ROUTE_EFFECT_VALUES,
  CONVERSATION_TASK_EFFECT_VALUES,
  CONVERSATION_TURN_CALL_REFUSAL_VALUES,
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_END_REASON_VALUES,
  CONVERSATION_TURN_LIMIT_SIDE_VALUES,
  CONVERSATION_TURN_LIMIT_VALUES,
  CONVERSATION_TURN_ORIGIN_VALUES,
  CONVERSATION_TURN_PRIORITY_CLASS_VALUES,
  CONVERSATION_TURN_REASON_MAX,
  CONVERSATION_TURN_STATE_VALUES,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationCallClass,
  type ConversationCallId,
  type ConversationCallKey,
  type ConversationCallRefusedBy,
  type ConversationCallState,
  type ConversationChannelState,
  type ConversationId,
  type ConversationInputId,
  type ConversationInputSlackMirror,
  type ConversationJudgmentId,
  type ConversationKind,
  type ConversationRouteEffect,
  type ConversationTaskEffect,
  type ConversationTopicId,
  type ConversationTurnCallRefusal,
  type ConversationTurnDecision,
  type ConversationTurnEndReason,
  type ConversationTurnId,
  type ConversationTurnLimit,
  type ConversationTurnLimitSide,
  type ConversationTurnOrigin,
  type ConversationTurnPriorityClass,
  type ConversationTurnRequesterKind,
  type ConversationTurnState,
  DELETED_SOURCE_REASON_VALUES,
  type DeletedSourceReason,
  ENDED_ATTEMPT_STATES,
  ENGAGEMENT_KIND_VALUES,
  ENV_VARIABLE_KIND_VALUES,
  ENV_VARIABLE_NAME_PATTERN,
  ENV_VARIABLE_VALUE_MAX_BYTES,
  type EngagementKind,
  EXECUTION_SEATS_BASIS_VALUES,
  type ExecutionSeatsBasis,
  GITHUB_APP_ROLE_VALUES,
  GITHUB_POLICY_SOURCE_VALUES,
  GITHUB_PULL_REQUEST_OUTCOME_STATE_VALUES,
  GITHUB_REVIEW_OUTCOME_STATE_VALUES,
  type GitHubAppRole,
  type GitHubCeiling,
  type GitHubFeatures,
  type GitHubPackagesAllowEntry,
  JUDGMENT_ANSWER_VALUES,
  JUDGMENT_FAILED_REASON_VALUES,
  JUDGMENT_GRADE_VALUES,
  JUDGMENT_NOT_CALLED_REASON_VALUES,
  JUDGMENT_RULE_DECISION_VALUES,
  JUDGMENT_RULE_REASON_VALUES,
  JUDGMENT_TARGET_REASON_VALUES,
  JUDGMENT_VOIDED_REASON_VALUES,
  type JudgmentAnswer,
  type JudgmentGrade,
  type JudgmentRecordOutcome,
  type JudgmentRecordReason,
  type JudgmentRuleDecision,
  type JudgmentRuleReason,
  KILL_RECEIPT_OPERATIONS,
  LINKED_ACCOUNT_PROVIDER_VALUES,
  LINKED_ACCOUNT_REVOKED_REASON_VALUES,
  LINKED_ACCOUNT_STATUS_VALUES,
  M1_DECISION_VALUES,
  M1_JUDGMENTS_PER_HOUR_DEFAULT,
  M1_JUDGMENTS_PER_HOUR_MAX,
  M1_MODEL_REASON_VALUES,
  M1_SUMMARY_OUTCOME_VALUES,
  type M1Decision,
  type M1SummaryOutcome,
  MCP_RESERVED_SERVER_NAMES,
  MEMORY_ACCESS_VALUES,
  MEMORY_BODY_MAX_BYTES,
  MEMORY_HARVEST_REFUSAL_CAUSE_VALUES,
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  MEMORY_PATH_MAX_DEPTH,
  MEMORY_SCAN_STATUS_VALUES,
  MEMORY_SCOPE_VALUES,
  MEMORY_STATE_VALUES,
  MEMORY_TITLE_MAX_LENGTH,
  MEMORY_TOMBSTONE_KIND_VALUES,
  MEMORY_WRITE_POLICY_VALUES,
  type MemoryHarvestRefusalCause,
  OPEN_PUSH_REQUEST_STATES,
  PAUSE_REASON_VALUES,
  PENDING_ACHIEVEMENT_JUDGMENT_STATUSES,
  type PlatformPrompt,
  PULL_REQUEST_STAGE_VALUES,
  PUSH_APPROVAL_BASIS_VALUES,
  PUSH_INTENT_REFUSAL_VALUES,
  PUSH_INTENT_STATUS_VALUES,
  PUSH_REQUEST_FLOW_VALUES,
  PUSH_REQUEST_ORIGIN_VALUES,
  PUSH_REQUEST_STATE_VALUES,
  RECEIPT_STATUS_VALUES,
  REPORT_MODE_CHOICES,
  type ReportModeChoice,
  SESSION_LINK_REPORT_MODE_VALUES,
  SESSION_LINK_ROLE_VALUES,
  SESSION_LINK_VISIBILITY_VALUES,
  SESSION_OUTCOME_CHECK_ERROR_VALUES,
  SESSION_OUTCOME_TYPE_VALUES,
  SESSION_SCOPE_VALUES,
  SESSION_SHARE_SCOPE_VALUES,
  SESSION_STATUS_VALUES,
  type SessionId,
  type SessionLinkReportMode,
  type SessionOutcome,
  type SessionOutcomeCheckError,
  type SessionOutcomeType,
  SLACK_APP_KIND_VALUES,
  SLACK_APP_STATE_VALUES,
  SLACK_CHANNEL_NAME_MAX,
  SLACK_INBOUND_DROP_REASON_VALUES,
  SLACK_INBOUND_EVENT_STATUS_VALUES,
  SLACK_MANIFEST_SYNC_ERROR_VALUES,
  SLACK_SURFACE_ACTION_VALUES,
  type SlackAppKind,
  type SlackAppState,
  type SlackInboundDropFields,
  type SlackInboundDropReason,
  type SlackInboundEventStatus,
  type SlackManifestSyncError,
  type SlackMessageRef,
  type SlackMirrorCorrelationId,
  SURFACE_BINDING_STATUS_VALUES,
  SURFACE_CHANNEL_KIND_VALUES,
  SURFACE_DISCLOSURE_VALUES,
  SURFACE_KIND_VALUES,
  SURFACE_MEMBERSHIP_STATE_VALUES,
  type SurfaceKind,
  type SurfaceMembershipState,
  TASK_CLOSED_REASONS,
  TASK_REPLY_KIND_VALUES,
  type TaskClosedReason,
  type TaskClosing,
  type TaskInterpretation,
  type TaskReplyKind,
  type TaskRequest,
  TEAM_MEMBER_ROLE_VALUES,
  TOOL_AUDIT_DECISION_VALUES,
  TOOL_AUDIT_PHASE_VALUES,
  TOOL_AUDIT_SOURCE_VALUES,
  UNFINISHED_ACHIEVEMENT_JUDGMENT_STATUSES,
  USAGE_TOOL_CALL_OUTCOME_VALUES,
  USER_LOCALE_VALUES,
  type UserLocale,
  VIEW_MARK_VALUES,
  type ViewMark,
  WAITING_PUSH_INTENT_STATUSES,
  WORKSPACE_ROLE_VALUES,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import type {
  ConversationTaskDraft,
  ConversationTurnSurfaceSubject,
  PricedBy,
  ProviderCallGrade,
  ProviderUsage,
  SecretOwnerRef,
  StoredMemoryHarvestAnswer,
  StoredSourceSet,
  SurfaceOutboxBody,
  SurfaceOutboxKind,
  SurfaceOutboxStatus,
  WorkspaceMcpOAuthPin,
  WorkspaceMcpTool,
  WorkspaceMcpUnlistableTool,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "./sql-literals.ts";

const bytea = customType<{ data: Uint8Array }>({
  dataType() {
    return "bytea";
  },
});

/** The largest `sessions.cost_usd` numeric(14, 6) holds; sums saturate here. */
export const MAX_SESSION_COST_USD = 99_999_999.999999;

export const sessionStatus = pgEnum("session_status", SESSION_STATUS_VALUES);
export const admissionState = pgEnum("admission_state", ADMISSION_STATE_VALUES);
export const receiptStatus = pgEnum("receipt_status", RECEIPT_STATUS_VALUES);

// The actions a grants row may hold, which its CHECK constraints pin: a
// subset of the contract's AUTHORIZATION_ACTION_VALUES.
export const GRANT_ACTION_VALUES = [
  "workspace.read",
  "workspace.manage",
  "agent.manage",
  "binding.manage",
  "binding.approve",
  "routine.manage",
  "session.read",
  "session.submit",
  "session.approve",
  "session.control",
  "session.recover",
  "memory.read",
  "memory.write",
  "artifact.read",
  "delivery.send",
] as const satisfies readonly AuthorizationAction[];
// Still exported from here, as before the contracts held it.
export { AUDIENCE_KIND_VALUES };
export const RESOURCE_KIND_VALUES = [
  "workspace",
  "session",
  "invite",
  "agent",
  "agent_release",
  "surface_binding",
  "session_link",
  "dispatch",
  "memory",
  "routine",
  "artifact",
] as const;
// Which resource kinds each action may be granted on: `session.read` on a
// workspace would be a workspace-wide read smuggled in through the resource.
const ACTION_RESOURCE_KINDS: Record<
  (typeof GRANT_ACTION_VALUES)[number],
  readonly (typeof RESOURCE_KIND_VALUES)[number][]
> = {
  "workspace.read": ["workspace"],
  "workspace.manage": ["workspace"],
  "agent.manage": ["workspace", "agent"],
  "binding.manage": ["workspace", "agent", "surface_binding"],
  "binding.approve": ["workspace", "agent", "surface_binding"],
  "routine.manage": ["workspace", "agent", "routine"],
  "session.read": ["session", "session_link"],
  "session.submit": ["session", "session_link", "surface_binding"],
  "session.approve": ["session", "session_link"],
  "session.control": ["session", "session_link"],
  "session.recover": ["session"],
  "memory.read": ["workspace", "agent", "memory"],
  "memory.write": ["workspace", "agent", "memory"],
  "artifact.read": ["artifact", "session"],
  "delivery.send": ["session", "session_link", "surface_binding"],
};
const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const textArrayLiteral = (values: readonly string[]) =>
  sql.raw(`ARRAY[${sqlList(values)}]::text[]`);
const SESSION_SCOPES_SQL = textArrayLiteral(SESSION_SCOPE_VALUES);
const GRANT_ACTIONS_SQL = textArrayLiteral(GRANT_ACTION_VALUES);
const RESOURCE_KINDS_SQL = sql.raw(sqlList(RESOURCE_KIND_VALUES));
const AUDIENCE_KINDS_SQL = sql.raw(sqlList(AUDIENCE_KIND_VALUES));
// `actions` must be a subset of what the row's resource kind admits.
const ACTIONS_FOR_RESOURCE_SQL = sql.raw(
  `CASE "resource_kind" ${RESOURCE_KIND_VALUES.map((kind) => {
    const allowed = GRANT_ACTION_VALUES.filter((action) =>
      ACTION_RESOURCE_KINDS[action].includes(kind),
    );
    return `WHEN '${kind}' THEN ARRAY[${sqlList(allowed)}]::text[]`;
  }).join(" ")} ELSE ARRAY[]::text[] END`,
);
// `<@` ignores dimensions, so a nested array would pass containment and come
// back where TypeScript expects string[]. Empty arrays have no dimensions.
const oneDimensional = (column: unknown) =>
  sql`coalesce(array_ndims(${column}), 1) = 1`;

// Identity. One workspace per installation for now; every row added by the
// interface track carries a workspace_id. Vocabularies are CHECK constraints
// rather than pg enums so that widening one is a plain additive migration. They
// take their values from the contracts, RESOURCE_KIND_VALUES above a subset.
export const workspaces = pgTable("workspaces", {
  id: uuid().primaryKey(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  settings: jsonb().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const users = pgTable(
  "users",
  {
    id: uuid().primaryKey(),
    email: text().notNull().unique(),
    /** argon2id; null for an account that only signs in externally. */
    passwordHash: text("password_hash"),
    displayName: text("display_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Account suspension. Losing one workspace is memberships.disabled_at, a
    // different thing.
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    // Null until the console saves one; Slack then tells them in English.
    locale: text().$type<UserLocale>(),
  },
  (table) => [
    // The unique above is case-sensitive, so lower-casing has to be a fact of
    // the row rather than a promise of the caller (contracts normalizeEmail).
    check(
      "users_email_lower_check",
      sql`${table.email} = lower(${table.email})`,
    ),
    check(
      "users_locale_check",
      sql`${table.locale} IN (${sql.raw(sqlList(USER_LOCALE_VALUES))})`,
    ),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    // Login resolves a user's workspaces; the PK leads with workspace_id.
    index("memberships_user_idx").on(table.userId),
    check(
      "memberships_role_check",
      sql`${table.role} IN (${sqlLiterals(WORKSPACE_ROLE_VALUES)})`,
    ),
  ],
);

export const invites = pgTable(
  "invites",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    email: text().notNull(),
    role: text().notNull(),
    /** sha256 of the one-time token; the token itself is never stored. */
    tokenHash: bytea("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // One redeemable invite per address and workspace: re-inviting revokes
    // the old row first, and two owners cannot each hand out a live token.
    // An expired-but-unrevoked row still counts here, on purpose.
    uniqueIndex("invites_live_email_uniq")
      .on(table.workspaceId, table.email)
      .where(sql`${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL`),
    check(
      "invites_role_check",
      sql`${table.role} IN (${sqlLiterals(WORKSPACE_ROLE_VALUES)})`,
    ),
    // Same rule as users.email, or the live-invite unique above would let
    // two spellings of one address stay redeemable at once.
    check(
      "invites_email_lower_check",
      sql`${table.email} = lower(${table.email})`,
    ),
    // An invite is consumed once: accepted or revoked, never both.
    check(
      "invites_single_outcome_check",
      sql`${table.acceptedAt} IS NULL OR ${table.revokedAt} IS NULL`,
    ),
  ],
);

export const loginMethods = pgTable(
  "login_methods",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: text().$type<"password" | "oidc">().notNull(),
    /** Ties an external row to its provider by the issuer's exact text. */
    issuer: text(),
    subject: text(),
    /** The address the provider vouched for when the account was linked. */
    emailAtLink: text("email_at_link"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /** Set when the person unlinked it; the row stays. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    uniqueIndex("login_methods_external_uniq")
      .on(table.kind, table.issuer, table.subject)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("login_methods_password_user_uniq")
      .on(table.userId)
      .where(sql`${table.kind} = 'password' AND ${table.deletedAt} IS NULL`),
    // One subject per issuer for a user. Also what the session lookup reads
    // to learn whether a user has any external method.
    uniqueIndex("login_methods_user_issuer_uniq")
      .on(table.userId, table.issuer)
      .where(sql`${table.kind} <> 'password' AND ${table.deletedAt} IS NULL`),
    check(
      "login_methods_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    check(
      "login_methods_kind_check",
      sql`${table.kind} IN ('password', 'oidc')`,
    ),
    check(
      "login_methods_external_check",
      sql`CASE WHEN ${table.kind} = 'password' THEN ${table.issuer} IS NULL AND ${table.subject} IS NULL ELSE ${table.issuer} IS NOT NULL AND ${table.subject} IS NOT NULL END`,
    ),
  ],
);

export const webSessions = pgTable(
  "web_sessions",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** sha256 of the cookie value. */
    tokenHash: bytea("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    userAgent: text("user_agent"),
    /**
     * The login_methods row this session was signed in with. Null only on a
     * session made before the column existed. No foreign key: the table
     * grows, and a session outliving its method is cut by the code that
     * removes the method.
     */
    loginMethodId: uuid("login_method_id"),
  },
  (table) => [
    // Logout-everywhere and the login lockout both walk a user's live sessions.
    index("web_sessions_user_live_idx")
      .on(table.userId)
      .where(sql`${table.revokedAt} IS NULL`),
    // The reconciler deletes rows 30 days past expiry.
    index("web_sessions_expires_at_idx").on(table.expiresAt),
    // Turning a provider off ends the live sessions its methods made.
    index("web_sessions_login_method_live_idx")
      .on(table.loginMethodId)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

/** When a person last saw a console view; it only moves forward. */
export const viewMarks = pgTable(
  "view_marks",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    view: text().$type<ViewMark>().notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId, table.view] }),
    check(
      "view_marks_view_check",
      sql`${table.view} IN (${sqlLiterals(VIEW_MARK_VALUES)})`,
    ),
  ],
);

/**
 * An OIDC provider people sign in with, one per issuer for the whole
 * installation. The client secret is not here: it is a `secret_values` row
 * owned by `login_provider:<id>`.
 */
export const loginProviders = pgTable(
  "login_providers",
  {
    /** Part of the redirect URI registered at the provider. */
    id: uuid().primaryKey(),
    displayName: text("display_name").notNull(),
    /** Exactly the discovery document's `issuer`; never changed afterwards. */
    issuer: text().notNull(),
    // The endpoints discovery named when it was last checked. Sign-in uses
    // these and does not read discovery again.
    authorizationEndpoint: text("authorization_endpoint").notNull(),
    tokenEndpoint: text("token_endpoint").notNull(),
    jwksUri: text("jwks_uri").notNull(),
    userinfoEndpoint: text("userinfo_endpoint"),
    signingAlgs: text("signing_algs").array().notNull(),
    issParameterRequired: boolean("iss_parameter_required").notNull(),
    /** Whether discovery advertised S256; shown, not enforced. */
    pkceAdvertised: boolean("pkce_advertised").notNull(),
    discoveryCheckedAt: timestamp("discovery_checked_at", {
      withTimezone: true,
    }).notNull(),
    /** Null until the redirect URI is registered at the provider. */
    clientId: text("client_id"),
    tokenAuthMethod: text("token_auth_method")
      .$type<"client_secret_basic" | "client_secret_post">()
      .notNull(),
    /** Lower-cased; empty restricts nothing. */
    allowedDomains: text("allowed_domains").array().notNull().default([]),
    jitRole: text("jit_role").$type<"member">(),
    requireVerifiedEmail: boolean("require_verified_email")
      .notNull()
      .default(true),
    enabled: boolean().notNull().default(false),
    /** Goes up with every connection or policy change, not with the name. */
    configRevision: integer("config_revision").notNull().default(1),
    /** The config_revision a test sign-in last passed with. */
    testedConfigRevision: integer("tested_config_revision"),
    testedAt: timestamp("tested_at", { withTimezone: true }),
    /** Goes up with every change; the edit conflict check. */
    revision: integer().notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by").references(() => users.id),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    // (issuer, subject) names a user, so two providers of one issuer would
    // name the same person twice.
    uniqueIndex("login_providers_issuer_uniq")
      .on(table.issuer)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "login_providers_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    check(
      "login_providers_display_name_check",
      sql`length(${table.displayName}) BETWEEN 1 AND 64`,
    ),
    check(
      "login_providers_token_auth_method_check",
      sql`${table.tokenAuthMethod} IN ('client_secret_basic', 'client_secret_post')`,
    ),
    check(
      "login_providers_jit_role_check",
      sql`${table.jitRole} IS NULL OR ${table.jitRole} = 'member'`,
    ),
    // A provider with no client id cannot be signed in with.
    check(
      "login_providers_enabled_client_check",
      sql`NOT ${table.enabled} OR ${table.clientId} IS NOT NULL`,
    ),
  ],
);

/**
 * Who may sign in with a password, for the whole installation. One row:
 * every change to it, and every change that depends on it, queues on its lock.
 */
export const loginSettings = pgTable(
  "login_settings",
  {
    /** Always true; with the check, what keeps the table to one row. */
    id: boolean().primaryKey().default(true),
    passwordLogin: text("password_login")
      .$type<"on" | "emergency_only">()
      .notNull()
      .default("on"),
    /**
     * The one owner who still signs in with a password under
     * `emergency_only`. Replaced, never cleared, once set.
     */
    emergencyAdminUserId: uuid("emergency_admin_user_id").references(
      () => users.id,
    ),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("login_settings_single_row_check", sql`${table.id}`),
    check(
      "login_settings_password_login_check",
      sql`${table.passwordLogin} IN ('on', 'emergency_only')`,
    ),
    // Passwords cannot be closed to everyone.
    check(
      "login_settings_emergency_admin_check",
      sql`${table.passwordLogin} = 'on' OR ${table.emergencyAdminUserId} IS NOT NULL`,
    ),
  ],
);

/**
 * Sign-in attempts counted per fixed window and shared by every API replica:
 * failed password guesses per account and per client network, and requests
 * to the token routes per client network. `key` is an HMAC of the email or
 * the network, so neither is stored. `count` keeps counting refused attempts
 * past the limit, which is how exactly one of them sees the window close.
 * The reconciler deletes rows a day after their window started, longer than
 * any window may be set to.
 */
export const authAttemptWindows = pgTable(
  "auth_attempt_windows",
  {
    kind: text().$type<AuthAttemptKind>().notNull(),
    key: text().notNull(),
    windowStartedAt: timestamp("window_started_at", {
      withTimezone: true,
    }).notNull(),
    /** Admitted attempts: failures, and reservations not yet settled. */
    count: integer().notNull(),
    /** Attempts refused because `count` had reached the limit. */
    refusals: integer().notNull().default(0),
    /** Whether the last attempt was refused; read back by the same upsert. */
    refused: boolean().notNull().default(false),
  },
  (table) => [
    primaryKey({
      name: "auth_attempt_windows_pk",
      columns: [table.kind, table.key],
    }),
    index("auth_attempt_windows_started_idx").on(table.windowStartedAt),
    check(
      "auth_attempt_windows_kind_check",
      sql`${table.kind} IN (${sqlLiterals(AUTH_ATTEMPT_KIND_VALUES)})`,
    ),
    check("auth_attempt_windows_count_check", sql`${table.count} >= 0`),
    check("auth_attempt_windows_refusals_check", sql`${table.refusals} >= 0`),
  ],
);

/**
 * The installation's Slack settings. No row until an owner saves one or an
 * upgrade carries SLACK_EVENTS_PUBLIC_URL in, which it does only then.
 */
export const slackSettings = pgTable(
  "slack_settings",
  {
    /** Always true; with the check, what keeps the table to one row. */
    id: boolean().primaryKey().default(true),
    /** Null: computed from CONSOLE_ORIGIN. */
    eventsPublicUrl: text("events_public_url"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("slack_settings_single_row_check", sql`${table.id}`)],
);

/**
 * Where GitHub's App webhooks enter, for the whole installation: one row,
 * absent until an owner saves one or a start carries GITHUB_WEBHOOK_BASE_URL in.
 */
export const githubWebhookSettings = pgTable(
  "github_webhook_settings",
  {
    /** Always true; with the check, what keeps the table to one row. */
    id: boolean().primaryKey().default(true),
    /** Null: no address GitHub reaches, so Apps get no webhook. */
    publicUrl: text("public_url"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("github_webhook_settings_single_row_check", sql`${table.id}`),
  ],
);

/**
 * Installation settings an owner keeps in the console, one row per key. A
 * row is never deleted, a reset to the default included: an absent row is
 * what lets an upgrade carry the key's old env value in.
 */
export const installationConfig = pgTable("installation_config", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const passwordResets = pgTable(
  "password_resets",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** sha256 of the one-time token; the token itself is never stored. */
    tokenHash: bytea("token_hash").notNull().unique(),
    /** The owner who issued the link; NULL when the operator CLI did. */
    issuedBy: uuid("issued_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Issuing a new link revokes the user's open one, so at most one link
    // per user can set a password.
    uniqueIndex("password_resets_live_user_uniq")
      .on(table.userId)
      .where(sql`${table.usedAt} IS NULL AND ${table.revokedAt} IS NULL`),
    check(
      "password_resets_single_outcome_check",
      sql`${table.usedAt} IS NULL OR ${table.revokedAt} IS NULL`,
    ),
  ],
);

// The one-time setup link that makes the first owner, kept here rather than
// in a process so any API replica accepts it. At most one row: issuing a new
// link deletes the old one, and the bootstrap that uses it deletes it. A link
// works only while `epoch` is still `setup_link_epoch`'s value and no live
// owner exists.
export const setupLinks = pgTable("setup_links", {
  tokenHash: bytea("token_hash").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  epoch: bigint("epoch", { mode: "number" }).notNull(),
  // Null on a link issued before 0349 (or by an image before it): such a link
  // has no id and takes any email.
  id: uuid(),
  /** The only address the link makes an owner for. */
  email: text(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Advanced by trigger `setup_link_epoch_bump` whenever a live owner stops being
// one (disabled, demoted, deleted). A sequence, not a row: nextval is seen by
// every transaction at once and takes no lock, so an owner that came and went
// while a link was out always outdates that link, however the writes overlapped.
export const setupLinkEpoch = pgSequence("setup_link_epoch");

// Spent BOOTSTRAP_TOKEN hashes from before setup links. Nothing reads or
// writes it now; a later migration drops it once no release in the support
// window does.
export const bootstrapTokenUses = pgTable("bootstrap_token_uses", {
  tokenHash: bytea("token_hash").primaryKey(),
  usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
});

// The shared Slack app installed in one Slack team, owned by one workspace.
// A row is registered `pending` from config, turns `verified` once
// `auth.test` confirms the app, team and bot user, and is `revoked` rather
// than deleted so that rows pointing at it keep their target. No secret is
// stored here; credentials stay in the config's references.
export const slackInstallations = pgTable(
  "slack_installations",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    appId: text("app_id").notNull(),
    teamId: text("team_id").notNull(),
    /** Known only once `auth.test` has answered. */
    botUserId: text("bot_user_id"),
    status: text()
      .$type<"pending" | "verified" | "revoked">()
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    unique("slack_installations_app_team_uniq").on(table.appId, table.teamId),
    // What agent_identities references, so an identity cannot pin another
    // workspace's install.
    unique("slack_installations_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    check(
      "slack_installations_status_check",
      sql`${table.status} IN ('pending', 'verified', 'revoked')`,
    ),
    check(
      "slack_installations_verified_check",
      sql`${table.status} <> 'verified' OR (${table.botUserId} IS NOT NULL AND ${table.verifiedAt} IS NOT NULL)`,
    ),
    check(
      "slack_installations_revoked_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
  ],
);

// Bot-started turns in one Slack thread since a person last wrote there,
// whichever of the workspace's agents ran them. Time never resets it.
export const slackThreadBotTurns = pgTable(
  "slack_thread_bot_turns",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    /**
     * The turns counted since `human_ts`, each "<message ts> <agent id>", so
     * a message Slack sends one agent twice counts once.
     */
    countedTurns: text("counted_turns").array().notNull().default([]),
    /** The person's latest message in the thread. */
    humanTs: text("human_ts"),
    /** The turn the limit first stopped; it says the stop line. */
    stopTurn: text("stop_turn"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "slack_thread_bot_turns_pkey",
      columns: [
        table.workspaceId,
        table.teamId,
        table.channelId,
        table.threadTs,
      ],
    }),
  ],
);

// Runtime secrets (Slack config token, app secrets), AES-256-GCM under the
// API's master key.
export const secretValues = pgTable(
  "secret_values",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    ownerRef: text("owner_ref").$type<SecretOwnerRef>().notNull(),
    purpose: text().notNull(),
    secretVersion: integer("secret_version").notNull(),
    keyVersion: integer("key_version").notNull(),
    nonce: bytea().notNull(),
    ciphertext: bytea().notNull(),
    last4: text().notNull(),
    /** No foreign key: the row outlives the account; null for a server write. */
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("secret_values_slot_uniq").on(
      table.workspaceId,
      table.ownerRef,
      table.purpose,
    ),
    check(
      "secret_values_versions_check",
      sql`${table.secretVersion} > 0 AND ${table.keyVersion} > 0`,
    ),
    check("secret_values_last4_check", sql`length(${table.last4}) = 4`),
  ],
);

// What the console and the rotator know about a workspace's App
// Configuration Token without opening it; the token pair itself is the
// workspace's `slack_config_token` secret. A deleted one stays; the
// workspace's next token is a new row.
export const slackConfigTokens = pgTable(
  "slack_config_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    state: text().$type<"active" | "needs_reentry">().notNull(),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    issuerUserId: text("issuer_user_id"),
    issuerTeamId: text("issuer_team_id"),
    previousIssuerUserId: text("previous_issuer_user_id"),
    issuerChangedAt: timestamp("issuer_changed_at", { withTimezone: true }),
    leaseId: uuid("lease_id"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    uniqueIndex("slack_config_tokens_workspace_uniq")
      .on(table.workspaceId)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "slack_config_tokens_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    check(
      "slack_config_tokens_state_check",
      sql`${table.state} IN ('active', 'needs_reentry')`,
    ),
    check(
      "slack_config_tokens_lease_check",
      sql`(${table.leaseId} IS NULL) = (${table.leaseUntil} IS NULL)`,
    ),
  ],
);

// A GitHub App connection registered in the console. Its private key is a
// secret_values row owned by `github_app:<id>`.
export const githubApps = pgTable(
  "github_apps",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    appId: bigint("app_id", { mode: "number" }).notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    htmlUrl: text("html_url").notNull(),
    apiBase: text("api_base").notNull(),
    role: text().$type<GitHubAppRole>().notNull().default("author"),
    /** `GET /app`'s permissions as last read; null until the first read. */
    permissions: jsonb().$type<Record<string, string>>(),
    permissionsCheckedAt: timestamp("permissions_checked_at", {
      withTimezone: true,
    }),
    /** `GET /app`'s `client_id`, for linking users; null until it is read. */
    clientId: text("client_id"),
    /** No foreign key: the row outlives the account. */
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    uniqueIndex("github_apps_workspace_app_uniq")
      .on(table.workspaceId, table.appId)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "github_apps_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    check("github_apps_app_id_check", sql`${table.appId} > 0`),
    check(
      "github_apps_role_check",
      sql`${table.role} IN (${sqlLiterals(GITHUB_APP_ROLE_VALUES)})`,
    ),
    check(
      "github_apps_permissions_check",
      sql`(${table.permissions} IS NULL) = (${table.permissionsCheckedAt} IS NULL)`,
    ),
  ],
);

// A GitHub App manifest's single-use state, stored as its SHA-256.
export const githubAppManifestStates = pgTable(
  "github_app_manifest_states",
  {
    stateHash: bytea("state_hash").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    actorUserId: uuid("actor_user_id").notNull(),
    role: text().$type<GitHubAppRole>().notNull(),
    /** Null: the actor's own account. */
    ownerLogin: text("owner_login"),
    public: boolean().notNull(),
    replacesAppId: bigint("replaces_app_id", { mode: "number" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("github_app_manifest_states_expires_idx").on(table.expiresAt),
    check(
      "github_app_manifest_states_role_check",
      sql`${table.role} IN (${sqlLiterals(GITHUB_APP_ROLE_VALUES)})`,
    ),
  ],
);

export const githubInstallationSnapshots = pgTable(
  "github_installation_snapshots",
  {
    connectionId: uuid("connection_id")
      .primaryKey()
      .references(() => githubApps.id, { onDelete: "cascade" }),
    appId: bigint("app_id", { mode: "number" }).notNull(),
    installations: jsonb().$type<unknown[]>().notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  },
);

export const githubInstallationStates = pgTable(
  "github_installation_states",
  {
    stateHash: bytea("state_hash").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id, { onDelete: "cascade" }),
    appId: bigint("app_id", { mode: "number" }).notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("github_installation_states_expires_idx").on(table.expiresAt),
  ],
);

// Who finished an installation started in the console. Display only: the
// setup URL GitHub returns to can be forged, so nothing decides on it.
export const githubInstallationLinks = pgTable(
  "github_installation_links",
  {
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id, { onDelete: "cascade" }),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    appId: bigint("app_id", { mode: "number" }).notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: the row outlives the account. */
    connectedBy: uuid("connected_by").notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.installationId] }),
    check(
      "github_installation_links_installation_id_check",
      sql`${table.installationId} > 0`,
    ),
  ],
);

// What the workspace lets its agents' GitHub settings reach. No row reads as
// the default ceiling (GITHUB_CEILING_DEFAULT) and no OAuth client secret.
export const githubWorkspaceSettings = pgTable("github_workspace_settings", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id),
  ceiling: jsonb().$type<GitHubCeiling>().notNull(),
  // The repositories agent sessions may reach. Null allows none. `revision`
  // covers it.
  repositoryCeiling: jsonb("repository_ceiling").$type<unknown>(),
  // contract: no code reads or writes `pull_request` or
  // `pull_request_revision` since the release after v0.6.6, their last user.
  // A later release drops them.
  pullRequest: jsonb("pull_request").$type<unknown>(),
  pullRequestRevision: integer("pull_request_revision").notNull().default(0),
  oauthClientSecretSet: boolean("oauth_client_secret_set")
    .notNull()
    .default(false),
  /**
   * The author connection people link their accounts with. Null with one
   * author connection reads as that one: an earlier image registers the
   * first without setting it.
   */
  userLinkConnectionId: uuid("user_link_connection_id").references(
    () => githubApps.id,
    { onDelete: "restrict" },
  ),
  revision: integer().notNull().default(1),
  /** No foreign key: the row outlives the account. */
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * The connection each catalog repository's work uses, per role. A row is not deleted when its connection is: the
 * connection id goes null and the gate refuses until an admin re-pins it or
 * the same App is added back.
 */
export const catalogRepositoryGitHubApps = pgTable(
  "catalog_repository_github_apps",
  {
    repositoryId: text("repository_id").notNull(),
    role: text().$type<GitHubAppRole>().notNull(),
    connectionId: uuid("connection_id").references(() => githubApps.id, {
      onDelete: "set null",
    }),
    appId: bigint("app_id", { mode: "number" }).notNull(),
    /** `claim`: made by a claim for its commit author. */
    pinnedBy: text("pinned_by")
      .$type<"selection" | "first_mint" | "admin" | "claim">()
      .notNull(),
    /** No foreign key: the row outlives the account. */
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.repositoryId, table.role] }),
    index("catalog_repository_github_apps_connection_idx").on(
      table.connectionId,
    ),
    check(
      "catalog_repository_github_apps_role_check",
      sql`${table.role} IN (${sqlLiterals(GITHUB_APP_ROLE_VALUES)})`,
    ),
    check(
      "catalog_repository_github_apps_pinned_by_check",
      sql`${table.pinnedBy} IN ('selection', 'first_mint', 'admin', 'claim')`,
    ),
  ],
);

// The GitHub Packages bot token's facts (the value is in `secret_values`)
// and the packages sessions may fetch with it. No row reads as no token and
// an empty allowlist.
export const githubPackagesSettings = pgTable("github_packages_settings", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id),
  allowlist: jsonb().$type<GitHubPackagesAllowEntry[]>().notNull(),
  tokenLogin: text("token_login"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  revision: integer().notNull().default(1),
  /** No foreign key: the row outlives the account. */
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * The runs the platform dispatched itself, on a branch: the only runs a
 * session may rerun, since GitHub's run alone cannot prove its ref was a
 * branch and not a tag of the same name.
 */
export const githubWorkflowDispatches = pgTable(
  "github_workflow_dispatches",
  {
    runId: bigint("run_id", { mode: "number" }).notNull(),
    repositoryId: text("repository_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => sessions.id),
    agentReleaseId: text("agent_release_id"),
    workflow: text().notNull(),
    /** A branch, without `refs/heads/`. */
    ref: text().notNull(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references((): AnyPgColumn => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "github_workflow_dispatches_pkey",
      columns: [table.repositoryId, table.runId],
    }),
  ],
);

export const slackApps = pgTable(
  "slack_apps",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text().$type<SlackAppKind>().notNull(),
    agentId: uuid("agent_id"),
    state: text().$type<SlackAppState>().notNull(),
    appId: text("app_id"),
    clientId: text("client_id"),
    redirectUrl: text("redirect_url").notNull(),
    eventsState: text("events_state")
      .$type<"pending" | "verified" | "failed">()
      .notNull()
      .default("pending"),
    eventsCheckedAt: timestamp("events_checked_at", { withTimezone: true }),
    eventsError: text("events_error"),
    /** The Request URL last sent to Slack; null until one is. */
    eventsUrl: text("events_url"),
    /**
     * When a request signed by this app last arrived, kept to within a
     * minute; null before any. Unlike events_state it also falls behind when Slack stops.
     */
    eventsReceivedAt: timestamp("events_received_at", { withTimezone: true }),
    /**
     * Why the app's manifest lacks what this build sends, from the last
     * check (a start of the API, a recheck or Finalize); null when it was
     * current or was never checked.
     */
    manifestSyncError: text(
      "manifest_sync_error",
    ).$type<SlackManifestSyncError>(),
    /** When Werft last compared or sent the manifest; null before any. */
    manifestSyncCheckedAt: timestamp("manifest_sync_checked_at", {
      withTimezone: true,
    }),
    /**
     * The scopes Slack granted the stored bot token (the install's answer,
     * refreshed by each start's manifest check); null when not known.
     */
    botScopes: text("bot_scopes").array(),
    createdByTokenUser: text("created_by_token_user"),
    /** No foreign key: the row outlives the account; null for the CLI. */
    createdBy: uuid("created_by"),
    signingSecretRef: text("signing_secret_ref"),
    clientSecretRef: text("client_secret_ref"),
    botTokenRef: text("bot_token_ref"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("slack_apps_app_id_key").on(table.appId),
    check(
      "slack_apps_events_state_check",
      sql`${table.eventsState} IN ('pending', 'verified', 'failed')`,
    ),
    uniqueIndex("slack_apps_live_agent_idx")
      .on(table.workspaceId, table.agentId)
      .where(
        sql`${table.kind} = 'agent' AND ${table.state} IN ('creating', 'created', 'deleting')`,
      ),
    uniqueIndex("slack_apps_live_link_idx")
      .on(table.workspaceId)
      .where(
        sql`${table.kind} = 'link' AND ${table.state} IN ('creating', 'created', 'deleting')`,
      ),
    foreignKey({
      name: "slack_apps_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "slack_apps_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(SLACK_APP_KIND_VALUES))})`,
    ),
    check(
      "slack_apps_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(SLACK_APP_STATE_VALUES))})`,
    ),
    check(
      "slack_apps_agent_check",
      sql`(${table.kind} = 'agent') = (${table.agentId} IS NOT NULL)`,
    ),
    check(
      "slack_apps_manifest_sync_error_check",
      sql`${table.manifestSyncError} IS NULL OR ${table.manifestSyncError} IN (${sql.raw(sqlList(SLACK_MANIFEST_SYNC_ERROR_VALUES))})`,
    ),
    check(
      "slack_apps_created_check",
      sql`${table.state} NOT IN ('created', 'deleting', 'deleted') OR (${table.appId} IS NOT NULL AND ${table.clientId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Install links in flight: the sha256 of each OAuth `state`, never the
 * value, with who may complete it for which agent's app. A row is deleted
 * when the link is completed, whatever the outcome, or once it expired.
 */
export const slackInstallStates = pgTable(
  "slack_install_states",
  {
    stateHash: bytea("state_hash").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id").notNull(),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    actorUserId: uuid("actor_user_id").notNull(),
    teamId: text("team_id").notNull(),
    redirectUrl: text("redirect_url").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("slack_install_states_expires_idx").on(table.expiresAt)],
);

// One row per (team_id, event_id): Slack keeps `event_id` across its retries.
export const slackInboundEvents = pgTable(
  "slack_inbound_events",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id").notNull(),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    teamId: text("team_id").notNull(),
    appId: text("app_id").notNull(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    eventSubtype: text("event_subtype"),
    eventTime: timestamp("event_time", { withTimezone: true }),
    status: text().$type<SlackInboundEventStatus>().notNull(),
    dropReason: text("drop_reason").$type<SlackInboundDropReason>(),
    payload: jsonb().$type<Record<string, unknown>>(),
    /**
     * A row dropped at the door: who posted it (bot_id, app_id, user) and its
     * subtypes, never its text, blocks or files. Null on rows that predate
     * it and on rows the `slack` role dropped.
     */
    dropFields: jsonb("drop_fields").$type<SlackInboundDropFields>(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * `<slack_app_id>:<channel>:<thread_ts ?? ts>`: the thread a message
     * belongs to. Null on dropped rows and on events outside a channel
     * message. The claim lines rows up by the channel in their payload
     * instead, one event of a channel at a time.
     */
    conversationKey: text("conversation_key"),
    /**
     * The event is a bot's (its payload names a bot_id), kept after the
     * payload is cleared. Null on rows intake dropped and on edits or deletes
     * marked where they arrived (none keeps a thread key; a worker's drop keeps
     * the flag and clears the key), and on rows an image before it wrote,
     * which the task clock reads as a person's.
     */
    fromBot: boolean("from_bot"),
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** Claims so far, lease expiries included. */
    attempts: integer().notNull().default(0),
    /** A failed attempt's backoff; unclaimable before it. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    /** A stop word alone, as intake read it; null from an older image. */
    stopWord: boolean("stop_word"),
    /** The next_attempt_at of a wait for a By The Way turn's end. */
    answerWaitUntil: timestamp("answer_wait_until", { withTimezone: true }),
  },
  (table) => [
    // Per app: the event_id two apps of one team receive for one message is
    // not documented to differ, and each app's copy is its own work.
    unique("slack_inbound_events_app_event_key").on(table.appId, table.eventId),
    foreignKey({
      name: "slack_inbound_events_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "slack_inbound_events_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(SLACK_INBOUND_EVENT_STATUS_VALUES))})`,
    ),
    check(
      "slack_inbound_events_drop_reason_check",
      sql`${table.dropReason} IS NULL OR ${table.dropReason} IN (${sql.raw(sqlList(SLACK_INBOUND_DROP_REASON_VALUES))})`,
    ),
    // A received row keeps its payload for the handler; a settled one may
    // have it cleared (processed at once, failed after
    // SLACK_INBOUND_FAILED_PAYLOAD_RETENTION_MS); a dropped one never has it.
    check(
      "slack_inbound_events_payload_check",
      sql`(${table.status} = 'dropped') = (${table.dropReason} IS NOT NULL) AND (${table.status} <> 'received' OR ${table.payload} IS NOT NULL) AND (${table.status} <> 'dropped' OR ${table.payload} IS NULL)`,
    ),
    check(
      "slack_inbound_events_drop_fields_check",
      sql`${table.status} = 'dropped' OR ${table.dropFields} IS NULL`,
    ),
    check(
      "slack_inbound_events_conversation_check",
      sql`${table.status} <> 'dropped' OR ${table.conversationKey} IS NULL`,
    ),
    check(
      "slack_inbound_events_claim_check",
      sql`(${table.claimToken} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND (${table.status} = 'received' OR ${table.claimToken} IS NULL)`,
    ),
    index("slack_inbound_events_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'received'`),
    index("slack_inbound_events_conversation_idx")
      .on(table.conversationKey, table.eventTime, table.receivedAt)
      .where(sql`${table.status} = 'received'`),
    // A thread's events not from a bot, newest last: a task's clock.
    index("slack_inbound_events_thread_received_idx")
      .on(table.conversationKey, table.receivedAt)
      .where(
        sql`${table.conversationKey} IS NOT NULL AND ${table.fromBot} IS NOT TRUE`,
      ),
    index("slack_inbound_events_failed_payload_idx")
      .on(table.receivedAt)
      .where(sql`${table.status} = 'failed' AND ${table.payload} IS NOT NULL`),
  ],
);

// A Slack message someone deleted: where it was and when, never its text. A
// mark of a message nothing Werft keeps points at (knownSlackSource) is
// removed SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS after `marked_at`, long
// enough for the message itself to arrive after its delete.
export const deletedSources = pgTable(
  "deleted_sources",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** `DELETED_SOURCE_REASON_VALUES`: kept for the audit, never checked. */
    reason: text()
      .$type<DeletedSourceReason>()
      .notNull()
      .default("slack_deleted"),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
    }),
    index("deleted_sources_marked_idx").on(table.markedAt),
    check(
      "deleted_sources_reason_check",
      sql`${table.reason} IN (${sql.raw(sqlList(DELETED_SOURCE_REASON_VALUES))})`,
    ),
  ],
);

// A Slack message someone edited, kept like a delete mark; a delete of the
// same message replaces it. Each edit moves both times on.
export const editedSources = pgTable(
  "edited_sources",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
    }),
    index("edited_sources_marked_idx").on(table.markedAt),
  ],
);

// A person's account on another service: today a Slack user, linked through
// Sign in with Slack. Rows are revoked, never deleted, so the receipts that
// name one keep their target; every status change bumps
// `revision`, which a decision made on an older reading compares against.
export const linkedAccounts = pgTable(
  "linked_accounts",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    provider: text().$type<"slack" | "github">().notNull(),
    /** The Slack team id. */
    externalTenant: text("external_tenant").notNull(),
    externalUserId: text("external_user_id").notNull(),
    /** Names from the last verification, for display; null on older links. */
    externalTenantName: text("external_tenant_name"),
    externalUserName: text("external_user_name"),
    status: text()
      .$type<"active" | "stale" | "revoked">()
      .notNull()
      .default("active"),
    revokedReason: text("revoked_reason").$type<"unlinked" | "offboarded">(),
    verifiedVia: text("verified_via")
      .$type<"slack_oidc" | "github_oauth">()
      .notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    revision: integer().notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    // One person per external account, and one account per person in each
    // Slack team, among the rows that still resolve.
    uniqueIndex("linked_accounts_external_live_uniq")
      .on(table.provider, table.externalTenant, table.externalUserId)
      .where(sql`${table.status} <> 'revoked'`),
    uniqueIndex("linked_accounts_user_live_uniq")
      .on(table.userId, table.provider, table.externalTenant)
      .where(sql`${table.status} <> 'revoked'`),
    index("linked_accounts_workspace_user_idx").on(
      table.workspaceId,
      table.userId,
    ),
    check(
      "linked_accounts_provider_check",
      sql`${table.provider} IN (${sqlLiterals(LINKED_ACCOUNT_PROVIDER_VALUES)})`,
    ),
    check(
      "linked_accounts_status_check",
      sql`${table.status} IN (${sqlLiterals(LINKED_ACCOUNT_STATUS_VALUES)})`,
    ),
    check(
      "linked_accounts_revoked_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL) AND (${table.status} = 'revoked') = (${table.revokedReason} IS NOT NULL)`,
    ),
    check(
      "linked_accounts_revoked_reason_check",
      sql`${table.revokedReason} IS NULL OR ${table.revokedReason} IN (${sqlLiterals(LINKED_ACCOUNT_REVOKED_REASON_VALUES)})`,
    ),
  ],
);

// One Grant row per `grantSchema`; the refs are stored as
// (kind, id) column pairs so the evaluator (I0-5a) matches them exactly in
// SQL without unpacking JSON. `service_principal_id` is always a service
// actor, so it carries no kind column.
export const grants = pgTable(
  "grants",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id").notNull(),
    servicePrincipalId: text("service_principal_id"),
    actions: text().array().notNull(),
    resourceKind: text("resource_kind").notNull(),
    resourceId: text("resource_id").notNull(),
    audienceKind: text("audience_kind").notNull(),
    audienceId: text("audience_id").notNull(),
    /** Narrows the key scope; never widens it. */
    scopes: text().array().notNull().default([]),
    revision: integer().notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Evaluation is one query by actor and resource; revoked rows
    // are kept as history and never match.
    index("grants_lookup_idx")
      .on(
        table.workspaceId,
        table.actorKind,
        table.actorId,
        table.resourceKind,
        table.resourceId,
      )
      .where(sql`${table.revokedAt} IS NULL`),
    check(
      "grants_actor_kind_check",
      sql`${table.actorKind} IN (${sqlLiterals(ACTOR_KIND_VALUES)})`,
    ),
    check(
      "grants_resource_kind_check",
      sql`${table.resourceKind} IN (${RESOURCE_KINDS_SQL})`,
    ),
    check(
      "grants_audience_kind_check",
      sql`${table.audienceKind} IN (${AUDIENCE_KINDS_SQL})`,
    ),
    check(
      "grants_actions_check",
      sql`cardinality(${table.actions}) > 0 AND ${oneDimensional(table.actions)} AND ${table.actions} <@ ${GRANT_ACTIONS_SQL}`,
    ),
    check(
      "grants_actions_resource_check",
      sql`${table.actions} <@ ${ACTIONS_FOR_RESOURCE_SQL}`,
    ),
    check(
      "grants_scopes_check",
      sql`${oneDimensional(table.scopes)} AND ${table.scopes} <@ ${SESSION_SCOPES_SQL}`,
    ),
    check("grants_revision_check", sql`${table.revision} >= 0`),
    // Same bounds as opaqueIdSchema (1..128) and resource/audience
    // refs (1..512), so an empty id cannot be stored and then never matched.
    check(
      "grants_id_length_check",
      sql`length(${table.actorId}) BETWEEN 1 AND 128 AND (${table.servicePrincipalId} IS NULL OR length(${table.servicePrincipalId}) BETWEEN 1 AND 128) AND length(${table.resourceId}) BETWEEN 1 AND 512 AND length(${table.audienceId}) BETWEEN 1 AND 512`,
    ),
    // A grant stored under workspace A must not name workspace B (
    // grantSchema): the evaluator compares the request's workspace with
    // workspace_id, so such a row would match across the boundary.
    check(
      "grants_workspace_ref_check",
      sql`(${table.resourceKind} <> 'workspace' OR ${table.resourceId} = ${table.workspaceId}::text) AND (${table.audienceKind} <> 'workspace' OR ${table.audienceId} = ${table.workspaceId}::text)`,
    ),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid().primaryKey(),
    claudeSessionId: text("claude_session_id"),
    ownerId: text("owner_id").notNull(),
    // Given at create or rename, else derived from the first message.
    // Null on rows from before it (not backfilled) and when the first
    // message had no text to derive one from.
    title: text(),
    // `derived` (cut from the first message) is the only title a generated
    // one replaces; `user` is one given at create or by rename. The default
    // is `user`: rows from before it, and an API from before it still
    // writing during a rollout, cannot tell the two kinds apart.
    titleSource: text("title_source", {
      enum: ["derived", "user", "generated"],
    })
      .notNull()
      .default("user"),
    // 'none' marks a session accepted without a repository. A null
    // repository_id alone cannot say that: it already means a row from
    // before the catalog, which no pair matches.
    repositoryMode: text("repository_mode", { enum: ["repository", "none"] })
      .notNull()
      .default("repository"),
    // Null exactly when repository_mode is 'none'.
    repoUrl: text("repo_url"),
    branch: text(),
    status: sessionStatus().notNull().default("queued"),
    admissionState: admissionState("admission_state")
      .notNull()
      .default("active"),
    revision: integer().notNull().default(0),
    leaseEpoch: integer("lease_epoch").notNull().default(0),
    executionGeneration: integer("execution_generation").notNull().default(0),
    authRevision: integer("auth_revision").notNull().default(0),
    executionId: text("execution_id"),
    // The model the session runs: its spec's (`sessions_pin_required`).
    model: text(),
    // The connection declared `billing: none` when the session was accepted.
    // Fixed on the row, not read from each API's catalog.
    unmetered: boolean().notNull().default(false),
    repositoryId: text("repository_id"),
    // The repositories besides its own the session was started with or
    // attached since, narrowing what its release lists. Null on a session that attaches
    // none, and on rows from before an omitted list was stored as empty: the
    // release's list applies whole.
    attachedRepositoryIds: text("attached_repository_ids").array(),
    checkpointRevision: integer("checkpoint_revision"),
    checkpointCommittedAt: timestamp("checkpoint_committed_at", {
      withTimezone: true,
    }),
    // Written once and never overwritten: the pinned image of the session's
    // first reserved launch, and the RuntimeFingerprint of the first
    // checkpoint committed with one. The fingerprint is not taken at
    // reservation: a launch that dies before any checkpoint never ran the
    // combination its image names. Null on rows from before them.
    firstWorkerImage: text("first_worker_image"),
    runtimeEngine: text("runtime_engine"),
    runtimeSdkVersion: text("runtime_sdk_version"),
    runtimeCliVersion: text("runtime_cli_version"),
    runtimeProfileSha256: text("runtime_profile_sha256"),
    // A CheckpointBlockReason that outlives the turn that produced it
    // (durability.ts CHECKPOINT_REASONS); null once a checkpoint commits.
    checkpointPendingReason: text("checkpoint_pending_reason"),
    // The attempt that reported the reason. A checkpoint clears a blocking
    // reason only when another attempt commits one: the runtime holds a
    // mirror failure for the whole run, so a checkpoint from the same attempt
    // was captured before the failure at best and proves nothing about what
    // came after. Any commit clears an advisory one.
    checkpointPendingAttemptId: text("checkpoint_pending_attempt_id"),
    // The earlier revision the session was last restored from because the
    // pointer's own checkpoint was damaged. While set, the session's state is
    // that revision's, not the pointer's; the next committed checkpoint, or
    // another attempt restoring the pointer, clears it. The attempt column
    // names the attempt that was last handed a restore plan on the current
    // pointer, fallback or not: that attempt is held to the base it was given.
    checkpointFallbackRevision: integer("checkpoint_fallback_revision"),
    checkpointRestoreAttemptId: text("checkpoint_restore_attempt_id"),
    // Set by a start_fresh recovery decision: the last turn that
    // ran before the operator accepted losing its context, and the pointer
    // the session had then. Turns up to the first are no longer a context
    // gap; checkpoints up to the second are retired and never restored,
    // since a new engine session started on top of neither.
    contextResetTurnSequence: integer("context_reset_turn_sequence"),
    contextResetCheckpointRevision: integer(
      "context_reset_checkpoint_revision",
    ),
    // The worker's last successful transcript mirror write, as it reported
    // it; only ever moves forward.
    lastTranscriptPersistedAt: timestamp("last_transcript_persisted_at", {
      withTimezone: true,
    }),
    // A stopped session's workspace being reclaimed: set under the
    // session lock before the volume is removed, cleared by the claim id that
    // set it once the removal settles. Resume refuses while it is set, so a
    // resumed session never has its workspace removed underneath it.
    workspaceReclaimId: text("workspace_reclaim_id"),
    workspaceReclaimWorkspaceId: text("workspace_reclaim_workspace_id"),
    workspaceReclaimClaimedAt: timestamp("workspace_reclaim_claimed_at", {
      withTimezone: true,
    }),
    // The stopped session's workspace is gone; a resume comes back on a new
    // one restored from the checkpoint. Cleared by that resume.
    workspaceReclaimedAt: timestamp("workspace_reclaimed_at", {
      withTimezone: true,
    }),
    // A closed session's workspace is kept until then; reclaim reads only
    // this. Set when a task's rules close it undecided from recovery_required,
    // the one close that sets it, which is how the Slack closing line tells
    // that close apart once archival has moved its events.
    workspaceRetainedUntil: timestamp("workspace_retained_until", {
      withTimezone: true,
    }),
    // When a task's time rules set it aside: open, its link kept, out of the
    // open-task count, its volume reclaimable once a restore point covers it.
    // Cleared when a turn is queued for it; a close leaves it as it was.
    dormantSince: timestamp("dormant_since", { withTimezone: true }),
    // Set by a checkpoint collection pass that found the session closed for
    // a day with no open push request: nothing it could collect again, so
    // later passes leave it out (settleCollection).
    checkpointCollectionSettledAt: timestamp(
      "checkpoint_collection_settled_at",
      { withTimezone: true },
    ),
    podId: text("pod_id"),
    pinned: boolean().notNull().default(false),
    lastTurnAt: timestamp("last_turn_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Interface track (I0-2). Null on every row from before it: legacy
    // sessions are not backfilled.
    workspaceId: uuid("workspace_id").references(() => workspaces.id),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdByApiKeyId: uuid("created_by_api_key_id").references(
      () => apiKeys.id,
    ),
    // The surface the creating request came from. Rows from before it got
    // it from their creator columns where those prove it (0158), else null.
    channel: text().$type<SurfaceKind>(),
    // The main conversation a Slack session belongs to: its channel's, or
    // for a DM its person's. Null on a session with no link (a standalone
    // one) and on one whose DM person cannot be found. Rows from before it
    // are filled by fillSessionParents at host start.
    parentConversationId: uuid("parent_conversation_id").references(
      (): AnyPgColumn => conversations.id,
    ),
    takeoverRequiredAt: timestamp("takeover_required_at", {
      withTimezone: true,
    }),
    agentReleaseId: text("agent_release_id").references(
      (): AnyPgColumn => agentReleases.id,
    ),
    // Started by an agent's admin to try a release before publishing it:
    // shared with no one, and every input and answer is judged again against
    // the agent's admins. Fixed at create.
    preview: boolean().notNull().default(false),
    // The spec this session runs: its release's `spec_source` with the
    // session's own model, and what it derives. The release stays immutable;
    // a model move rewrites these four with `model` in one statement. Same
    // shapes and digests as agent_releases, so verifyReleaseSpec reads both.
    // Null on a session whose release has no verified spec, and on rows from
    // before: the reconciliation counts and repairs them. All null or all set.
    runtimeSpec: jsonb("runtime_spec").$type<Record<string, unknown>>(),
    specSource: jsonb("spec_source").$type<Record<string, unknown>>(),
    specSourceDigest: text("spec_source_digest"),
    specDigest: text("spec_digest"),
    // `platformPromptSchema`, written with the row and never updated: every
    // claim hands it to the worker as it is, since it is part of the
    // checkpoint fingerprint. Null is revision 0, no platform paragraph,
    // which every row from before it is.
    platformPrompt: jsonb("platform_prompt").$type<PlatformPrompt>(),
    // What this session's Messages calls cost, as the egress proxy metered
    // them: each is priced and added once (provider_usage), the
    // engine's calls and a tool's alike. An estimate. Sessions from before
    // it carry the engine's own turn totals up to that point.
    // Compared against SESSION_COST_LIMIT_USD at dispatch.
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    // Every token of those same calls (input, cache writes and reads, output),
    // whatever they cost. A provider_usage insert trigger (migration 0127)
    // adds them, so every API build counts them. Compared against
    // SESSION_TOKEN_LIMIT wherever cost_usd is compared against its limit.
    providerTokens: bigint("provider_tokens", { mode: "number" })
      .notNull()
      .default(0),
    // Whether the last status event the stream carries about input said
    // needs_input. A record of what was published, not a state
    // it flips only in the transaction that writes that status event.
    inputAnnounced: boolean("input_announced").notNull().default(false),
    // An operator revoked this session's execution authority.
    // Independent of admission_state on purpose: every lifecycle path that
    // would dispatch again (resume, start_fresh, a claim) refuses while it
    // is set, and only the operator's restore command clears it.
    executionRevokedAt: timestamp("execution_revoked_at", {
      withTimezone: true,
    }),
    executionRevokedReason: text("execution_revoked_reason"),
    // A Slack message among the sources of one of the session's turns was
    // deleted (stopOnDeletedSource). Like executionRevokedAt it is apart
    // from admission_state: the session stops, and resume, start_fresh and
    // every new message refuse while it is set. Nothing clears it; a close
    // ends the session.
    sourceDeletedAt: timestamp("source_deleted_at", { withTimezone: true }),
    // Startups that failed before their worker was ready for input: a restore
    // not reported ready, or any claim that never asked for input. The attempt
    // is the one claimed and not yet ready the count is consecutive, cleared by
    // a ready worker, and at its limit the session waits in recovery_required.
    // Until then no launch is made before retry_at. The reason is the last
    // failed attempt's. Named for the restores they first counted.
    restoreAttemptId: text("restore_attempt_id"),
    restoreFailureCount: integer("restore_failure_count").notNull().default(0),
    restoreRetryAt: timestamp("restore_retry_at", { withTimezone: true }),
    restoreFailureReason: text("restore_failure_reason"),
    // The worker pool that may run this session. Chosen when the
    // session is created and never changed after: every signal and launch
    // copies it, and a claim only binds a session whose partition is the
    // launch's, so a claim never moves a session to another pool.
    partition: text().notNull().default("default"),
    // Why the session is pausing or paused when the system, not a person,
    // asked: 'awaiting_input' is a park on unanswered requests. Null for a
    // person's pause. A trigger (migration await_park) clears it whenever
    // admission_state leaves pausing and paused, on every write path.
    pauseReason: text("pause_reason"),
    // When the session entered `paused`, the clock of its workspace TTL. A
    // trigger (migration paused_at) sets it on entering and clears it on
    // leaving, on every write path; null means the workspace is kept.
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    // The session's own park and expiry waits, as given at create. Resolved
    // against the installation's values and cap whenever a request is
    // registered; null means none given.
    permissionWaitOverride: jsonb("permission_wait_override"),
    // Whose GitHub policy the session runs on, fixed at create: `release`
    // its pinned release's, `agent` the agent's settings row at every use.
    githubPolicySource: text("github_policy_source")
      .notNull()
      .default("release"),
    // The first turn's usage basis and requester (turns.usage_basis), kept on
    // the session for what later limits read; never changed.
    usageBasis: text("usage_basis"),
    usageTeamId: uuid("usage_team_id"),
    requesterKind: text("requester_kind"),
    requesterId: text("requester_id"),
    callerLimit: jsonb("caller_limit").$type<unknown>(),
    callerLimitDigest: text("caller_limit_digest"),
    // An `agent` session's GitHub settings as they were when it started
    // (`githubPolicyStartSchema`); later changes can only narrow them for it.
    // Null on a session without one, which reads the row alone.
    githubPolicyStart: jsonb("github_policy_start").$type<unknown>(),
    // The agent's MCP settings as they were when the session started
    // (`mcpStartSchema`); later changes can only narrow them for it. Null
    // on a session started without a settings row, which follows its
    // release's card and pins.
    mcpStart: jsonb("mcp_start").$type<unknown>(),
    // The workspace MCP servers the agent had on when the session started,
    // with their tools then (`workspaceMcpStartSchema`); later changes can
    // only narrow them for it. Null on a session started before the column,
    // which reaches no workspace server.
    workspaceMcpStart: jsonb("workspace_mcp_start").$type<unknown>(),
    // The agent's run rules and their revision as a session started while
    // run rules applied. Nothing writes or reads it any more; kept with the
    // rows written then.
    engineSettingsStart: jsonb("engine_settings_start").$type<unknown>(),
    // The user variables the session took when it was accepted
    // (`envStartSchema`). A plain entry keeps its value so claims, retries and
    // restores replay it; a trigger drops the values when the session closes.
    // Null on a session that declared no variable.
    envStart: jsonb("env_start").$type<unknown>(),
    extensions: jsonb("extensions").$type<unknown>(),
    // The run configs (`RuntimeConfig[]`, newest first, at most
    // MAX_RESTORE_CONFIGS) the session's checkpoints were made under before
    // its model moved. A claim offers them as restore_runtime_configs, so an
    // older checkpoint still hashes to a digest a worker can match. Null
    // while the session ran one config only.
    legacyRuntimeConfigs: jsonb("legacy_runtime_configs").$type<unknown>(),
    // The people whose personal memory this session has read. Only its owner
    // may share or hand it over, and what it produces carries them as taint.
    personalSubjects: uuid("personal_subjects")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    // A task session's fields (sessions/task-fields.ts), null on every other
    // session and on rows from before them. The request is the server's,
    // written once when the task opens; so are the closing rules, which a
    // standalone session also gets when a task is handed to it and loses
    // when that is taken back. The interpretation is the model's. The closed
    // reason is set when the task closes, which is only ever a closing or
    // closed session.
    taskRequest: jsonb("task_request").$type<TaskRequest>(),
    taskInterpretation: jsonb(
      "task_interpretation",
    ).$type<TaskInterpretation>(),
    taskClosing: jsonb("task_closing").$type<TaskClosing>(),
    taskClosedReason: text("task_closed_reason").$type<TaskClosedReason>(),
  },
  (table) => [
    check(
      "sessions_spec_check",
      sql`(${table.runtimeSpec} IS NULL) = (${table.specSource} IS NULL) AND (${table.runtimeSpec} IS NULL) = (${table.specSourceDigest} IS NULL) AND (${table.runtimeSpec} IS NULL) = (${table.specDigest} IS NULL)`,
    ),
    check("sessions_cost_usd_nonneg", sql`${table.costUsd} >= 0`),
    check(
      "sessions_github_policy_source_check",
      sql`${table.githubPolicySource} IN (${sql.raw(sqlList(GITHUB_POLICY_SOURCE_VALUES))})`,
    ),
    check(
      "sessions_pause_reason_check",
      sql`${table.pauseReason} IS NULL OR (${table.pauseReason} IN (${sqlLiterals(PAUSE_REASON_VALUES)}) AND ${table.admissionState} IN ('pausing', 'paused'))`,
    ),
    check(
      "sessions_channel_check",
      sql`${table.channel} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
    check(
      "sessions_title_source_check",
      sql`${table.titleSource} IN ('derived', 'user', 'generated')`,
    ),
    check(
      "sessions_restore_failure_count_check",
      sql`${table.restoreFailureCount} >= 0`,
    ),
    check(
      "sessions_execution_revoked_check",
      sql`(${table.executionRevokedAt} IS NULL) = (${table.executionRevokedReason} IS NULL)`,
    ),
    check(
      "sessions_task_closed_reason_check",
      sql`${table.taskClosedReason} IS NULL OR (${table.taskClosedReason} IN (${sqlLiterals(TASK_CLOSED_REASONS)}) AND ${table.admissionState} IN ('closing', 'closed'))`,
    ),
    check(
      "sessions_repository_mode_check",
      sql`(${table.repositoryMode} = 'repository' AND ${table.repoUrl} IS NOT NULL AND ${table.branch} IS NOT NULL) OR (${table.repositoryMode} = 'none' AND ${table.repositoryId} IS NULL AND ${table.repoUrl} IS NULL AND ${table.branch} IS NULL)`,
    ),
    uniqueIndex("sessions_pod_uniq")
      .on(table.podId)
      .where(sql`${table.podId} IS NOT NULL`),
    index("sessions_workspace_idx")
      .on(table.workspaceId)
      .where(sql`${table.workspaceId} IS NOT NULL`),
    // An owner's distinct parent conversations, walked one per probe, and
    // the sessions of one of them: the private channels a read across
    // sessions asks about (privateChannels).
    index("sessions_owner_parent_idx")
      .on(table.ownerId, table.parentConversationId)
      .where(sql`${table.parentConversationId} IS NOT NULL`),
    index("sessions_created_by_user_idx")
      .on(table.createdByUserId)
      .where(sql`${table.createdByUserId} IS NOT NULL`),
    index("sessions_takeover_idx")
      .on(table.workspaceId, table.takeoverRequiredAt)
      .where(sql`${table.takeoverRequiredAt} IS NOT NULL`),
    // Usage summaries and series pick an installation's sessions by period.
    index("sessions_created_at_idx").on(table.createdAt),
    // A workspace's in-flight sessions, newest first: the running list and
    // the agent cards' tally find these few without reading every session.
    index("sessions_owner_in_flight_idx")
      .on(table.ownerId, table.createdAt, table.id)
      .where(sql`${table.status} IN ('running', 'needs_input')`),
    // The reconciler's sweep for waits that ended with no write.
    index("sessions_input_announced_idx")
      .on(table.id)
      .where(sql`${table.inputAnnounced}`),
    // The sessions a checkpoint collection pass still visits.
    index("sessions_collection_unsettled_idx")
      .on(table.id)
      .where(sql`${table.checkpointCollectionSettledAt} IS NULL`),
    // Lets a later table reference (session_id, owner_id, workspace_id) as
    // one FK. That only pins the row to its session's workspace when the
    // referencing side declares workspace_id NOT NULL (or MATCH FULL): with
    // MATCH SIMPLE a NULL there skips the check. Legacy sessions, whose
    // workspace_id is NULL, are unreachable through such an FK by design.
    unique("sessions_id_owner_workspace_uniq").on(
      table.id,
      table.ownerId,
      table.workspaceId,
    ),
  ],
);

// The one request for a generated title a session gets, made after its first
// turn completed and charged to the attempt that ran it, which the proxy's
// usage report names. Its token is what the egress proxy presents; a row is
// kept once settled, so a session is never asked about twice.
export const sessionTitleRequests = pgTable(
  "session_title_requests",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    tokenHash: bytea("token_hash").notNull(),
    // The session's auth_revision at issue: a revocation since refuses it.
    authRevision: integer("auth_revision").notNull(),
    // The title at issue. One that changed since was renamed, if by an API
    // from before title_source, so it is not replaced.
    issuedTitle: text("issued_title"),
    // The first authorization uses the token up: one request, one exchange.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("session_title_requests_token_uniq").on(table.tokenHash),
  ],
);

// Retained content the installation holds. A deferred `turns` insert trigger
// (`storage_usage_charge_turn`) charges every input at the commit of the
// transaction that writes it, and refuses the commit when the sum it wrote is
// past the limit the acceptance set (admitInput), so no concurrent acceptance
// can race past STORAGE_LIMIT_BYTES and this row is locked for the commit
// alone. A writer that sets no limit (a platform turn) is charged only.
// One row per scope: today only "installation".
export const storageUsage = pgTable(
  "storage_usage",
  {
    scope: text().primaryKey(),
    bytes: bigint({ mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("storage_usage_bytes_nonneg", sql`${table.bytes} >= 0`)],
);

/**
 * Why a cut-off turn's input was left out of the turn after it: the turn is
 * its continuation ([Continue]), whose input it already is; Slack or an admin
 * deleted its message; the web input it came from can no longer be read
 * where it is kept; or an emergency stop of its channel cut it off, so only
 * a person's [Continue] goes on from it.
 */
export const PREPEND_SKIP_REASONS = [
  "continuation",
  "deleted_source",
  "unreadable_web_input",
  "emergency_stopped",
] as const;
export type PrependSkipReason = (typeof PREPEND_SKIP_REASONS)[number];

export const turns = pgTable(
  "turns",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    // Public turn_id: 1-based position within the session, not the global id.
    sequence: integer().notNull(),
    message: text().notNull(),
    status: text().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    resultJson: jsonb("result_json"),
    attemptId: text("attempt_id"),
    deliveryStartedAt: timestamp("delivery_started_at", { withTimezone: true }),
    terminalReason: text("terminal_reason"),
    outcomeUnknown: boolean("outcome_unknown").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The human whose input started the turn; null on the api-key path. */
    actorId: uuid("actor_id").references(() => users.id),
    /** The surface the input came from; null on rows from before 0185. */
    channel: text().$type<SurfaceKind>(),
    /** The Slack message the input came from; null off Slack and before 0193. */
    slackMessage: jsonb("slack_message").$type<SlackMessageRef>(),
    /** W3C traceparent of the API request span that queued the turn; null before 0263 or when the request was untraced. */
    traceContext: text("trace_context"),
    // Why the person or key that queued the turn could use the agent, and who
    // they were. Null before 0267, for a session without an agent, and for a
    // caller with no workspace. No foreign keys: the row is a record of what
    // held then.
    usageBasis: text("usage_basis"),
    usageTeamId: uuid("usage_team_id"),
    requesterKind: text("requester_kind"),
    // Opaque text, as a principal's ids are elsewhere on the row.
    requesterId: text("requester_id"),
    // The credential the requester came in on (`requesterAuthSchema`),
    // written with the turn and never changed. Null before 0315. A reader
    // takes a shape it cannot parse as no record.
    requesterAuth: jsonb("requester_auth").$type<unknown>(),
    callerChannel: text("caller_channel"),
    callerLimitDigest: text("caller_limit_digest"),
    // What the turn came from (`StoredSourceSet`): Slack places and input
    // ids, never text. Null for none and before 0324.
    sources: jsonb().$type<StoredSourceSet>(),
    // How the agent's memory folder reaches this turn (`MEMORY_ACCESS_VALUES`),
    // judged once when the turn is handed out; harvesting reads this, never
    // the worker's word. Null when nothing judged it.
    memoryAccess: text("memory_access"),
    // The turn right before, which its worker's lost lease cut off, as the
    // first delivery of this turn judged it: its input went in front of this
    // turn's, or, with a skip reason, was left out. A redelivery reads it
    // and decides the same. Null when no cut-off turn came right before.
    prependedTurn: integer("prepended_turn"),
    prependSkipReason: text("prepend_skip_reason").$type<PrependSkipReason>(),
    // When the control plane stored the turn's first answer text, on its own
    // clock (first-reply.ts); written once. Null when no answer came, and on
    // turns from before the column.
    firstReplyAt: timestamp("first_reply_at", { withTimezone: true }),
    // Whose share of the slots the turn counts against, which of its lines it
    // waits in (`queueKeysOf`) and since when. Null before 0456 and from a
    // release not writing them: read as the session's own, chat, created_at.
    queueOwner: text("queue_owner").$type<QueueOwnerKey>(),
    queueSource: text("queue_source").$type<QueueSourceKey>(),
    queueSince: timestamp("queue_since", { withTimezone: true }),
    // The platform's ask that the running turn stop before its next tool
    // (boundary-stop.ts), and when its worker said it will not. A declined
    // ask keeps its time and reason; a turn that ends first just ends.
    boundaryStopRequestedAt: timestamp("boundary_stop_requested_at", {
      withTimezone: true,
    }),
    boundaryStopReason: text(
      "boundary_stop_reason",
    ).$type<BoundaryStopReason>(),
    boundaryStopDeclinedAt: timestamp("boundary_stop_declined_at", {
      withTimezone: true,
    }),
    // turnPersonFlags (queue-keys.ts); where it waits reads sentByPerson only.
    sentByPerson: boolean("sent_by_person").notNull().default(false),
    fromPersonMessage: boolean("from_person_message").notNull().default(false),
  },
  (table) => [
    check(
      "turns_boundary_stop_check",
      sql`(${table.boundaryStopRequestedAt} IS NULL) = (${table.boundaryStopReason} IS NULL) AND (${table.boundaryStopReason} IS NULL OR ${table.boundaryStopReason} IN (${sqlLiterals(BOUNDARY_STOP_REASON_VALUES)})) AND (${table.boundaryStopDeclinedAt} IS NULL OR ${table.boundaryStopRequestedAt} IS NOT NULL)`,
    ),
    // Queued turns per owner.
    index("turns_queued_owner_idx")
      .on(table.queueOwner)
      .where(sql`${table.status} = 'queued'`),
    check(
      "turns_memory_access_check",
      sql`${table.memoryAccess} IN (${sqlLiterals(MEMORY_ACCESS_VALUES)})`,
    ),
    // Which turns a delete mark's place is in, direct or inherited.
    index("turns_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    uniqueIndex("turns_session_sequence_uniq").on(
      table.sessionId,
      table.sequence,
    ),
    // The turn an attempt was handed last, which every egress check reads.
    index("turns_attempt_sequence_idx")
      .on(table.attemptId, table.sequence)
      .where(sql`${table.attemptId} IS NOT NULL`),
    // The few turns not yet settled, which the metrics and installation
    // usage count by status; outcome_unknown waits on an operator.
    index("turns_unsettled_status_idx")
      .on(table.status)
      .where(
        sql`${table.status} IN ('queued', 'running', 'needs_input', 'outcome_unknown')`,
      ),
    // The home timeline's window over ended turns.
    index("turns_ended_at_idx")
      .on(table.endedAt)
      .where(sql`${table.endedAt} IS NOT NULL`),
    check(
      "turns_channel_check",
      sql`${table.channel} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
    check(
      "turns_prepend_skip_reason_check",
      sql`${table.prependSkipReason} IS NULL OR (${table.prependedTurn} IS NOT NULL AND ${table.prependSkipReason} IN (${sql.raw(sqlList(PREPEND_SKIP_REASONS))}))`,
    ),
  ],
);

// A row opened from a push request names it; the alpha columns stay as
// they were.
export const pullRequests = pgTable(
  "pull_requests",
  {
    sessionId: uuid("session_id").references(() => sessions.id),
    url: text().notNull(),
    pushRequestId: uuid("push_request_id").references(() => pushRequests.id),
    ownerId: text("owner_id"),
    repositoryId: text("repository_id"),
    number: integer(),
    head: text(),
    base: text(),
    receiptId: uuid("receipt_id").references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.url] }),
    uniqueIndex("pull_requests_push_request_idx").on(table.pushRequestId),
  ],
);

// What a session made. Written by the server
// only; a pull request's row shares (session_id, url) and receipt_id with its
// pull_requests row, without a foreign key, as the table will hold more types.
export const sessionOutcomes = pgTable(
  "session_outcomes",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => sessions.id),
    agentReleaseId: text("agent_release_id"),
    // Copied from the release when written, so a sum never joins releases.
    agentId: uuid("agent_id"),
    type: text().$type<SessionOutcomeType>().notNull(),
    url: text().notNull(),
    repositoryId: text("repository_id"),
    externalId: text("external_id"),
    state: text().$type<SessionOutcome["state"]>().notNull(),
    stateChangedAt: timestamp("state_changed_at", {
      withTimezone: true,
    }).notNull(),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // When GitHub last answered; a claim leaves it alone.
    stateCheckedAt: timestamp("state_checked_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    checkError: text("check_error").$type<SessionOutcomeCheckError>(),
    metadata: jsonb()
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // A merged pull request's files by what it did to each, read once at the
    // merge; null when unread: merged before they were kept, or not listed whole.
    filesAdded: integer("files_added"),
    filesModified: integer("files_modified"),
    filesRemoved: integer("files_removed"),
    receiptId: uuid("receipt_id").references((): AnyPgColumn => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("session_outcomes_session_type_url_key").on(
      table.sessionId,
      table.type,
      table.url,
    ),
    index("session_outcomes_refresh_idx")
      .on(table.stateCheckedAt)
      .where(
        sql`${table.type} = 'github_pull_request' AND ${table.state} <> 'merged'`,
      ),
    check(
      "session_outcomes_type_check",
      sql`${table.type} IN (${sql.raw(sqlList(SESSION_OUTCOME_TYPE_VALUES))})`,
    ),
    check(
      "session_outcomes_pull_request_state_check",
      sql`${table.type} <> 'github_pull_request' OR ${table.state} IN (${sql.raw(sqlList(GITHUB_PULL_REQUEST_OUTCOME_STATE_VALUES))})`,
    ),
    check(
      "session_outcomes_review_state_check",
      sql`${table.type} <> 'github_review' OR ${table.state} IN (${sql.raw(sqlList(GITHUB_REVIEW_OUTCOME_STATE_VALUES))})`,
    ),
    check(
      "session_outcomes_check_error_check",
      sql`${table.checkError} IS NULL OR ${table.checkError} IN (${sql.raw(sqlList(SESSION_OUTCOME_CHECK_ERROR_VALUES))})`,
    ),
    check(
      "session_outcomes_lease_check",
      sql`(${table.leaseToken} IS NULL) = (${table.leaseExpiresAt} IS NULL)`,
    ),
  ],
);

// One GitHub rate-limit unit the outcome refresher spends from, shared by
// every API replica: an App installation, or the user behind a PAT.
export const outcomeRefreshQuotas = pgTable("outcome_refresh_quotas", {
  quotaKey: text("quota_key").primaryKey(),
  // The last x-ratelimit-limit seen; null before the first.
  rateLimit: integer("rate_limit"),
  windowStart: timestamp("window_start", { withTimezone: true })
    .notNull()
    .defaultNow(),
  used: integer().notNull().default(0),
  pausedUntil: timestamp("paused_until", { withTimezone: true }),
});

export const events = pgTable(
  "events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    type: text().notNull(),
    payload: jsonb().notNull(),
    // The engine-neutral fields the control plane derived from payload,
    // kept apart so payload stays what the worker sent (a resend is compared
    // against it). Null until derived; read merged under payload's own keys.
    neutral: jsonb(),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    attemptId: text("attempt_id"),
    sourceSequence: integer("source_sequence"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("events_session_id_idx").on(table.sessionId, table.id),
    uniqueIndex("events_attempt_sequence_uniq")
      .on(table.sessionId, table.attemptId, table.sourceSequence)
      .where(sql`${table.attemptId} IS NOT NULL`),
    // The ends of what an engine said on its own after a turn: few per
    // session, each owed one follow-up post (afterTurnReplies).
    index("events_after_turn_result_idx")
      .on(table.sessionId, table.id)
      .where(
        sql`${table.type} = 'result' AND (${table.neutral} ->> 'after_turn') IS NOT NULL`,
      ),
  ],
);

/**
 * One archived chunk of a session's events: the rows with ids from
 * `from_id` through `through_id` now live only in the checkpoint bucket
 * object at `object_key`, version `version_id`, held, as one JSON line per row
 * with the events columns as stored (session-event-archives.ts). A session's
 * chunks never overlap and every event row left for it is past the last one.
 */
export const sessionEventArchives = pgTable(
  "session_event_archives",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    fromId: bigint("from_id", { mode: "number" }).notNull(),
    throughId: bigint("through_id", { mode: "number" }).notNull(),
    objectKey: text("object_key").notNull(),
    versionId: text("version_id").notNull(),
    // Of the gzip object as stored.
    sha256: text().notNull(),
    eventCount: integer("event_count").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    // The chunk's last row, for readers that took them from the newest event.
    lastCreatedAt: timestamp("last_created_at", {
      withTimezone: true,
    }).notNull(),
    lastOccurredAt: timestamp("last_occurred_at", {
      withTimezone: true,
    }).notNull(),
    // Written only by the previous release, which reads the newest chunk's
    // pair for its session list and merges it into the next chunk. The
    // defaults are an empty activity over no events, which that release
    // reads as one with nothing archived. A later migration drops both.
    activity: jsonb()
      .notNull()
      .default({
        last: null,
        tool_count: 0,
        error_count: 0,
        subagent_count: 0,
        current_tool: null,
        window: { events: 0, complete: false, since: null },
      }),
    activityThrough: bigint("activity_through", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.fromId] }),
    check(
      "session_event_archives_range_check",
      sql`${table.fromId} <= ${table.throughId} AND ${table.eventCount} > 0`,
    ),
  ],
);

/**
 * One row per tool call, projected from the tool_use and tool_result events by
 * the reconciler (`projectToolCalls`), paired as the run tree pairs them. A
 * read of the usage API never parses events. No foreign keys: a key on
 * session_id would take KEY SHARE on the session row, which a worker append
 * holds FOR UPDATE, so each projection batch and the appends of its sessions
 * would wait on each other. Nothing deletes sessions; event rows leave only
 * once archived, their content kept in the object a `session_event_archives`
 * row names.
 */
export const toolCalls = pgTable(
  "tool_calls",
  {
    useEventId: bigint("use_event_id", { mode: "number" }).notNull(),
    // The tool_use block's place in its event's content.
    ord: integer().notNull(),
    sessionId: uuid("session_id").notNull(),
    // attempt_id, '' for none: a null attempt pairs with null.
    attemptKey: text("attempt_key").notNull(),
    // null when the block's id is no string: such a call pairs with nothing.
    toolUseId: text("tool_use_id"),
    name: text().notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    // used_at, else created_at: when the call shows as made.
    at: timestamp({ withTimezone: true }).notNull(),
    // The tool_use event's created_at, which the period cuts on.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    resultEventId: bigint("result_event_id", { mode: "number" }),
    resultAt: timestamp("result_at", { withTimezone: true }),
    outcome: text().notNull().default("unknown"),
    // Both times known only; a result stamped before its call is 0.
    ms: bigint({ mode: "number" }),
  },
  (table) => [
    primaryKey({ columns: [table.useEventId, table.ord] }),
    check(
      "tool_calls_outcome_check",
      sql`${table.outcome} IN (${sqlLiterals(USAGE_TOOL_CALL_OUTCOME_VALUES)})`,
    ),
    check("tool_calls_ms_check", sql`${table.ms} >= 0`),
    // tool_use id before attempt, so a denied permission request, which may
    // have been answered under another attempt, finds its call by the pair.
    uniqueIndex("tool_calls_session_tool_use_uniq")
      .on(table.sessionId, table.toolUseId, table.attemptKey)
      .where(sql`${table.toolUseId} IS NOT NULL`),
    index("tool_calls_recent_idx").on(
      table.name,
      table.at.desc(),
      table.useEventId.desc(),
      table.ord.desc(),
    ),
    index("tool_calls_slowest_idx").on(
      table.name,
      table.ms.desc().nullsLast(),
      table.useEventId.desc(),
      table.ord.desc(),
    ),
    index("tool_calls_created_at_idx").on(table.createdAt),
    // A scope with few sessions reads its calls from them; the name-led
    // indexes above would walk every call of the tool in the period.
    index("tool_calls_session_name_idx").on(table.sessionId, table.name),
  ],
);

/**
 * A tool's description as a session's engine declared it at init, projected
 * with tool_calls. Only MCP tools have one; the adapter has already redacted it
 * and cut it to one line. A usage read takes the newest one among the sessions
 * it may see, so a description never crosses into a scope whose sessions did
 * not declare it.
 */
export const toolDescriptions = pgTable(
  "tool_descriptions",
  {
    sessionId: uuid("session_id").notNull(),
    name: text().notNull(),
    description: text().notNull(),
    // The init event's id: of two inits in a session the later one wins.
    eventId: bigint("event_id", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.name] }),
    check(
      "tool_descriptions_description_check",
      sql`char_length(${table.description}) BETWEEN 1 AND 200`,
    ),
    index("tool_descriptions_name_idx").on(table.name, table.eventId.desc()),
  ],
);

/**
 * How far `projectToolCalls` has read events: every event with an id at or
 * below `applied_through` is in tool_calls. One row.
 */
export const toolCallProgress = pgTable(
  "tool_call_progress",
  {
    id: integer().primaryKey(),
    appliedThrough: bigint("applied_through", { mode: "number" })
      .notNull()
      .default(0),
    // The batch size a statement timeout cut it down to, kept across passes;
    // null is the reconciler's configured size.
    batchSize: integer("batch_size"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("tool_call_progress_one_row", sql`${table.id} = 1`)],
);

/**
 * How far `fillNeutralFields` has read events: every event at or below
 * `filled_through` carries the engine-neutral fields its session's codec
 * gives it, where one could be told. `history_through` is the newest event
 * stored before the control plane wrote those fields itself; until the fill
 * passes it, `projectToolCalls` reads no further than the fill. One row.
 */
export const neutralFieldProgress = pgTable(
  "neutral_field_progress",
  {
    id: integer().primaryKey(),
    filledThrough: bigint("filled_through", { mode: "number" })
      .notNull()
      .default(0),
    historyThrough: bigint("history_through", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("neutral_field_progress_one_row", sql`${table.id} = 1`)],
);

/**
 * tool_calls summed per UTC day of created_at and tool name, once for each
 * scope a usage read can ask for, so a read touches days × tools rows
 * whatever the volume. A session's calls count under scope_key '' (the
 * installation), `user:<user_id>:<owner_id>` and `api_key:<key_id>:<owner_id>`
 * for whoever started it, each once with agent_key '' and once more with its
 * agent's id. `hist` counts timed calls per duration bucket
 * (`tool_ms_bucket`), the only way to a median across rows.
 */
export const toolCallDays = pgTable(
  "tool_call_days",
  {
    scopeKey: text("scope_key").notNull(),
    agentKey: text("agent_key").notNull(),
    day: date({ mode: "string" }).notNull(),
    name: text().notNull(),
    calls: integer().notNull(),
    failed: integer().notNull(),
    timed: integer().notNull(),
    totalMs: bigint("total_ms", { mode: "number" }).notNull(),
    // Never lowered when an earlier result replaces a call's time.
    maxMs: bigint("max_ms", { mode: "number" }).notNull(),
    hist: integer().array().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.scopeKey, table.agentKey, table.day, table.name],
    }),
    check(
      "tool_call_days_hist_check",
      sql`array_length(${table.hist}, 1) = 161`,
    ),
  ],
);

/**
 * tool_calls counted per name and stored outcome by its insert, update,
 * delete and truncate triggers (migration session_data_rollups), so the
 * platform metrics read a row per pair instead of every call. `first_at` is
 * the earliest created_at that entered the row; the least over a name's rows
 * is the name's first call. A denied call still counts under its stored
 * outcome here: the metrics read moves it to `denied`.
 */
export const toolCallOutcomes = pgTable(
  "tool_call_outcomes",
  {
    name: text().notNull(),
    outcome: text().notNull(),
    calls: bigint({ mode: "number" }).notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.name, table.outcome] })],
);

export const queueMessages = pgTable(
  "queue_messages",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    kind: text().notNull(),
    payload: jsonb().notNull(),
    visibleAt: timestamp("visible_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    claimedBy: text("claimed_by"),
    claimToken: uuid("claim_token"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("queue_messages_pick_idx")
      .on(table.sessionId, table.id)
      .where(sql`${table.claimedBy} IS NULL`),
    // nextInput polls for a session's head every few hundred milliseconds and
    // looks at claimed rows too, which the partial index above cannot serve.
    index("queue_messages_head_idx").on(table.sessionId, table.kind, table.id),
  ],
);

export const unassignedSessions = pgTable("unassigned_sessions", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => sessions.id),
  signaledAt: timestamp("signaled_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  partition: text().notNull().default("default"),
});

export const receipts = pgTable(
  "receipts",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    operation: text().notNull(),
    targetRef: jsonb("target_ref").notNull(),
    status: receiptStatus().notNull().default("accepted"),
    result: jsonb(),
    error: jsonb(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** `receiptActorSchema`: principal plus the human behind it. */
    actor: jsonb(),
    requestId: text("request_id"),
  },
  (table) => [
    index("receipts_owner_created_at_idx").on(table.ownerId, table.createdAt),
    index("receipts_request_idx").on(table.requestId),
    // The terminate deadline sweep runs every scheduler and reconciler pass
    // and must not read the whole receipt history to find the few open ones.
    // An execution revocation is swept the same way.
    index("receipts_open_terminate_idx")
      .on(table.createdAt)
      .where(
        sql`${table.operation} IN (${sqlLiterals(KILL_RECEIPT_OPERATIONS)}) AND ${table.status} = 'accepted'`,
      ),
  ],
);

// No foreign keys, so a row outlives the session, key or user it names for
// as long as the workspace keeps audit rows.
export const authzDecisions = pgTable(
  "authz_decisions",
  {
    id: uuid().primaryKey(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ownerId: text("owner_id").notNull(),
    workspaceId: uuid("workspace_id"),
    principalKind: text("principal_kind"),
    principalId: text("principal_id"),
    actorUserId: uuid("actor_user_id"),
    agentId: uuid("agent_id"),
    agentReleaseId: text("agent_release_id"),
    linkedAccountId: text("linked_account_id"),
    linkedAccountRevision: integer("linked_account_revision"),
    surface: jsonb().notNull(),
    action: text().notNull(),
    resourceKind: text("resource_kind").notNull(),
    resourceId: text("resource_id"),
    outcome: text().notNull(),
    reasonCode: text("reason_code").notNull(),
    justification: text(),
    policyVersion: text("policy_version").notNull(),
    requestId: text("request_id").notNull(),
    // Access decisions; null on every other row.
    accessAxis: text("access_axis").$type<AccessAxis>(),
    sessionId: uuid("session_id"),
    turnId: integer("turn_id"),
    // The delegation chain, earliest agent first.
    via: jsonb().$type<{ agent_id: string; release_id: string }[]>(),
    granted: jsonb().$type<AccessGranted>(),
    ruleMode: text("rule_mode").$type<AccessRule["mode"]>(),
    accessPolicyRevision: integer("access_policy_revision"),
    ruleId: uuid("rule_id"),
    rulePosition: integer("rule_position"),
    teamSnapshot: jsonb("team_snapshot"),
  },
  (table) => [
    index("authz_decisions_request_idx").on(table.requestId),
    index("authz_decisions_at_idx").on(table.at),
    // The owner's audit list reads one workspace's rows newest first.
    index("authz_decisions_owner_at_idx").on(table.ownerId, table.at),
    check(
      "authz_decisions_outcome_check",
      sql`${table.outcome} IN (${sqlLiterals(AUTHORIZATION_OUTCOME_VALUES)})`,
    ),
    check(
      "authz_decisions_principal_check",
      sql`(${table.principalKind} IS NULL) = (${table.principalId} IS NULL)`,
    ),
  ],
);

export const toolCallAudits = pgTable(
  "tool_call_audits",
  {
    id: uuid().primaryKey().defaultRandom(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    workspaceId: uuid("workspace_id"),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    turnId: bigint("turn_id", { mode: "number" }).notNull(),
    attemptId: text("attempt_id").notNull(),
    callKey: text("call_key").notNull(),
    phase: text().notNull(),
    toolUseId: text("tool_use_id"),
    parentToolUseId: text("parent_tool_use_id"),
    toolName: text("tool_name").notNull(),
    mcpServer: text("mcp_server"),
    inputSha256: text("input_sha256"),
    inputBytes: integer("input_bytes"),
    decision: text().notNull(),
    basis: text().notNull(),
    agentId: uuid("agent_id"),
    agentReleaseId: text("agent_release_id"),
    actorUserId: uuid("actor_user_id"),
    principalKind: text("principal_kind"),
    principalId: text("principal_id"),
    // The running turn's requester (turns.requester_kind/id). Null on rows
    // from before it was recorded.
    requesterKind: text("requester_kind"),
    requesterId: text("requester_id"),
    surface: text().$type<SurfaceKind>(),
    pendingRequestId: text("pending_request_id"),
    answeredBy: jsonb("answered_by"),
    answerSurface: text("answer_surface").$type<SurfaceKind>(),
    answerDecisionId: uuid("answer_decision_id"),
    source: text().notNull(),
    recordVersion: integer("record_version").notNull(),
  },
  (table) => [
    uniqueIndex("tool_call_audits_call_idx").on(
      table.sessionId,
      table.attemptId,
      table.turnId,
      table.callKey,
      table.phase,
    ),
    uniqueIndex("tool_call_audits_approval_once_idx")
      .on(table.pendingRequestId)
      .where(sql`${table.phase} = 'decided' AND ${table.basis} = 'approval'`),
    index("tool_call_audits_session_at_idx").on(table.sessionId, table.at),
    index("tool_call_audits_workspace_at_idx").on(table.workspaceId, table.at),
    index("tool_call_audits_at_idx").on(table.at),
    check(
      "tool_call_audits_phase_check",
      sql`${table.phase} IN (${sqlLiterals(TOOL_AUDIT_PHASE_VALUES)})`,
    ),
    check(
      "tool_call_audits_decision_check",
      sql`${table.decision} IN (${sqlLiterals(TOOL_AUDIT_DECISION_VALUES)})`,
    ),
    check(
      "tool_call_audits_phase_decision_check",
      sql`(${table.phase} = 'asked') = (${table.decision} = 'require_approval')`,
    ),
    check(
      "tool_call_audits_source_check",
      sql`${table.source} IN (${sqlLiterals(TOOL_AUDIT_SOURCE_VALUES)})`,
    ),
    check(
      "tool_call_audits_principal_check",
      sql`(${table.principalKind} IS NULL) = (${table.principalId} IS NULL)`,
    ),
    check(
      "tool_call_audits_input_check",
      sql`(${table.inputSha256} IS NULL) = (${table.inputBytes} IS NULL)`,
    ),
    check(
      "tool_call_audits_surface_check",
      sql`${table.surface} IS NULL OR ${table.surface} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    principal: text().notNull(),
    operation: text().notNull(),
    resource: text().notNull(),
    key: text().notNull(),
    payloadHash: text("payload_hash").notNull(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.principal, table.operation, table.resource, table.key],
    }),
  ],
);

export const pendingRequests = pgTable(
  "pending_requests",
  {
    requestId: text("request_id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnId: bigint("turn_id", { mode: "number" })
      .notNull()
      .references(() => turns.id),
    attemptId: text("attempt_id").notNull(),
    kind: text().notNull(),
    payload: jsonb().notNull(),
    inputHash: text("input_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Closed to clients: answered, given up on by the worker, or invalidated
    // with its attempt. The worker's own acknowledgement is `settled_at`.
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    answer: jsonb(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    // Per session, allocated under the session row lock, so commit order is
    // sequence order and the worker's answers_after cursor never skips one.
    answerSequence: integer("answer_sequence"),
    answerReceiptId: uuid("answer_receipt_id").references(() => receipts.id),
    // Who answered, where, and the session.approve decision that let them:
    // the answer receipt's actor shape, so a key with no person is still
    // named. No FK on the decision: audit retention prunes authz_decisions
    // and the approval row outlives it. Null on rows answered before 0137.
    answeredBy: jsonb("answered_by"),
    answerSurface: text("answer_surface"),
    answerDecisionId: uuid("answer_decision_id"),
    // The authorization subject of whoever allowed this request for the
    // session, judged again before each later call the allow covers. Null
    // for every other answer, and for allows given before the column, which then
    // cover nothing.
    sessionAllowSubject: jsonb("session_allow_subject"),
    // The authorization subject of whoever allowed this permission request,
    // for the session or not. A parked allow's grant is judged again on it
    // before the call it allows runs. Null for a deny or a question, and for
    // allows given before the column, whose grants then allow nothing: the
    // call is asked again.
    allowSubject: jsonb("allow_subject"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    // answered | expired | cancelled from the worker; lost when the
    // execution went away before it said.
    settledOutcome: text("settled_outcome"),
    // Why the worker cancelled it (park | shutdown | interrupt | refused),
    // and what its run said of a delivered answer (applied | stale |
    // unknown). Null from a worker older than them and where it did not say.
    settledReason: text("settled_reason"),
    settledAnswerResult: text("settled_answer_result"),
    // Set when the worker handed the `question` event to the gateway
    // a replay must carry the same pair. Null for a worker that
    // publishes the event itself.
    toolUseId: text("tool_use_id"),
    tool: text(),
    // When the worker should park the turn on this request. Null on rows
    // from before it and for a wait that never parks.
    parkAt: timestamp("park_at", { withTimezone: true }),
    // The expiry the row takes when its turn parks, in place of the live one
    // in expires_at. Null for a wait without a park time.
    parkedExpiresAt: timestamp("parked_expires_at", { withTimezone: true }),
    // Written by the transaction that finalizes the parked turn with its
    // checkpoint. From then the row stays answerable whatever happens to
    // the attempt that asked, until it is answered, expires or is closed.
    parkedAt: timestamp("parked_at", { withTimezone: true }),
    // When pendingControl first handed the answer to a worker. An answer
    // with none never reached an engine.
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    // The approval-wait checkpoint taken while the engine waited on this
    // row; a later one of the same turn takes over every row still waiting.
    checkpointRef: text("checkpoint_ref").references(
      () => approvalCheckpoints.manifestRef,
    ),
  },
  (table) => [
    index("pending_requests_unresolved_session_idx")
      .on(table.sessionId)
      .where(sql`${table.resolvedAt} IS NULL`),
    index("pending_requests_park_due")
      .on(table.parkAt)
      .where(
        sql`${table.parkedAt} IS NULL AND ${table.resolvedAt} IS NULL AND ${table.parkAt} IS NOT NULL`,
      ),
    uniqueIndex("pending_requests_session_answer_sequence_idx").on(
      table.sessionId,
      table.answerSequence,
    ),
    // What pendingControl hands out: answered, not yet acknowledged.
    index("pending_requests_undelivered_attempt_idx")
      .on(table.attemptId, table.answerSequence)
      .where(
        sql`${table.answeredAt} IS NOT NULL AND ${table.settledAt} IS NULL`,
      ),
    // The calls the platform metrics count as denied.
    index("pending_requests_denied_tool_use_idx")
      .on(table.sessionId, table.toolUseId)
      .where(
        sql`${table.kind} = 'permission' AND (${table.answer} ->> 'decision') = 'deny' AND ${table.toolUseId} IS NOT NULL`,
      ),
    // The home timeline's window over asked inputs.
    index("pending_requests_created_at_idx").on(table.createdAt),
    check(
      "pending_requests_answer_surface_check",
      sql`${table.answerSurface} IN (${sqlLiterals(SURFACE_KIND_VALUES)})`,
    ),
    check(
      "pending_requests_approval_check",
      sql`(${table.answerSurface} IS NULL) = (${table.answerDecisionId} IS NULL) AND (${table.answerSurface} IS NULL OR ${table.answeredAt} IS NOT NULL) AND (${table.answeredBy} IS NULL OR ${table.answerSurface} IS NOT NULL)`,
    ),
  ],
);

// A checkpoint captured while a turn waited on a person, committed with the
// request it covers. It reaches the session pointer only when the execution
// goes with that wait intact (confirmExecutionGoneAtomic); otherwise the turn's
// own checkpoint takes its revision and garbage collection removes its objects
// like any other attempt directory.
export const approvalCheckpoints = pgTable("approval_checkpoints", {
  manifestRef: text("manifest_ref").primaryKey(),
  sessionId: uuid("session_id")
    .notNull()
    .references(() => sessions.id),
  revision: integer().notNull(),
  manifestSha256: text("manifest_sha256").notNull(),
  manifestVersion: text("manifest_version"),
  versionsHeld: boolean("versions_held").notNull(),
  transcriptBytes: bigint("transcript_bytes", { mode: "number" }),
  // Carried to checkpoints.runtime_* when promoted.
  runtimeEngine: text("runtime_engine"),
  runtimeSdkVersion: text("runtime_sdk_version"),
  runtimeCliVersion: text("runtime_cli_version"),
  runtimeProfileSha256: text("runtime_profile_sha256"),
  attemptId: text("attempt_id")
    .notNull()
    .references(() => attempts.id),
  turnId: bigint("turn_id", { mode: "number" })
    .notNull()
    .references(() => turns.id),
  // The last answer sequence the worker had applied when it captured.
  answersThrough: integer("answers_through").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  // A tool was admitted after the capture.
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  promotedAt: timestamp("promoted_at", { withTimezone: true }),
});

// An invalidation that came before the registration carrying its checkpoint
// committed: that registration still may, and must find it void. Keyed by the
// attempt too: another attempt naming the same ref voids nothing of this one's.
export const approvalCheckpointVoids = pgTable(
  "approval_checkpoint_voids",
  {
    manifestRef: text("manifest_ref").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    voidedAt: timestamp("voided_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.manifestRef, table.sessionId, table.attemptId],
    }),
  ],
);

// An answer to a parked permission request, to be spent once by the turn
// that resumes it. The tool, input hash and who answered stay on the
// request row; copying them here would let the two disagree.
export const permissionGrants = pgTable("permission_grants", {
  requestId: text("request_id")
    .primaryKey()
    .references(() => pendingRequests.requestId, { onDelete: "cascade" }),
  sessionId: uuid("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  turnId: bigint("turn_id", { mode: "number" })
    .notNull()
    .references(() => turns.id),
  // The attempt whose claim last carried it; null until one has.
  attemptId: text("attempt_id").references(() => attempts.id),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

// The turn that carries a parked one on with its answers, delivered ahead of
// the session's other queued turns. Its own table, so turns rows stay as
// narrow as the plans over them were tuned for.
export const turnContinuations = pgTable("turn_continuations", {
  turnId: bigint("turn_id", { mode: "number" })
    .primaryKey()
    .references(() => turns.id, { onDelete: "cascade" }),
  parkedTurnId: bigint("parked_turn_id", { mode: "number" })
    .notNull()
    .unique()
    .references(() => turns.id, { onDelete: "cascade" }),
});

// What a stop did, under the key of the request that asked for it: a retry
// of that request replays it, so it never cancels or interrupts later work.
export const sessionStops = pgTable(
  "session_stops",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    cancelled: integer().notNull(),
    // The turn sequence the stop interrupted; null when none was running.
    runningTurnId: text("running_turn_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.idempotencyKey] })],
);

// A Slack push approval's follow-up turn, held while the session had a turn
// running: that turn may open the pull request itself, so the next turn end
// queues the follow-up only if no pull request is recorded by then, and
// deletes the row either way.
export const pushFollowUps = pgTable("push_follow_ups", {
  pushRequestId: uuid("push_request_id")
    .primaryKey()
    .references((): AnyPgColumn => pushRequests.id, { onDelete: "cascade" }),
  sessionId: uuid("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  message: text().notNull(),
});

// A session result the platform may push to `agent/<session-id>` once a human
// approves it. The commit is pinned when the request is made, so what is
// approved is what is pushed, however far the session moves on.
export const pushRequests = pgTable(
  "push_requests",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    checkpointRevision: integer("checkpoint_revision").notNull(),
    gitCommit: text("git_commit").notNull(),
    targetBranch: text("target_branch").notNull(),
    state: text().notNull().default("requested"),
    requestedBy: jsonb("requested_by").notNull(),
    requestReceiptId: uuid("request_receipt_id")
      .notNull()
      .references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    decidedBy: jsonb("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionReason: text("decision_reason"),
    decisionReceiptId: uuid("decision_receipt_id").references(
      () => receipts.id,
    ),
    pushStartedAt: timestamp("push_started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    pushError: jsonb("push_error"),
    pushReceiptId: uuid("push_receipt_id").references(() => receipts.id),
    repositoryBinding: text("repository_binding"),
    pushAttempts: integer("push_attempts").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    // Null on rows from before these and while undecided. A `policy`
    // approval is judged again before it runs; a person's stands.
    approvalBasis: text("approval_basis"),
    approvalSettingsRevision: integer("approval_settings_revision"),
    // `intent`: made by the intent runner from a revision a finished turn
    // pinned, so the latest-checkpoint rules do not apply to it.
    origin: text().notNull().default("direct"),
    // Fixed at creation; the install setting never decides it later.
    flow: text().notNull().default("legacy"),
    // Filled and run by the pull-request drain; the same-target check reads
    // `pr_state` here so a later push waits for an unfinished PR stage.
    pullRequestIntent: jsonb("pull_request_intent"),
    prState: text("pr_state"),
    // The pull-request drain's claim: the token fences every write of a
    // dropped claim; `pr_next_attempt_at` is the backoff after a forge error.
    prClaimToken: uuid("pr_claim_token"),
    prLeaseExpiresAt: timestamp("pr_lease_expires_at", { withTimezone: true }),
    prAttempts: integer("pr_attempts").notNull().default(0),
    prNextAttemptAt: timestamp("pr_next_attempt_at", { withTimezone: true }),
    // A public code and detail for the stage's end (`head_moved`, ...).
    prError: text("pr_error"),
    prErrorDetails: jsonb("pr_error_details"),
    // Which pull request, at which head commit, the drain verified. Only the
    // drain's path writes these; a row saved by the public open is unverified.
    prVerifiedNumber: integer("pr_verified_number"),
    prVerifiedHeadSha: text("pr_verified_head_sha"),
  },
  (table) => [
    index("push_requests_pr_drain_idx")
      .on(table.prState, table.prNextAttemptAt)
      .where(sql`${table.prState} IN ('due','opening')`),
    check(
      "push_requests_origin_check",
      sql`${table.origin} IN (${sql.raw(sqlList(PUSH_REQUEST_ORIGIN_VALUES))})`,
    ),
    check(
      "push_requests_flow_check",
      sql`${table.flow} IN (${sql.raw(sqlList(PUSH_REQUEST_FLOW_VALUES))})`,
    ),
    check(
      "push_requests_pr_state_check",
      sql`${table.prState} IS NULL OR ${table.prState} IN (${sql.raw(sqlList(PULL_REQUEST_STAGE_VALUES))})`,
    ),
    index("push_requests_pr_open_idx")
      .on(table.sessionId, table.repositoryId, table.targetBranch)
      .where(sql`${table.prState} IN ('due','opening')`),
    check(
      "push_requests_approval_basis_check",
      sql`${table.approvalBasis} IS NULL OR ${table.approvalBasis} IN (${sql.raw(sqlList(PUSH_APPROVAL_BASIS_VALUES))})`,
    ),
    check(
      "push_requests_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(PUSH_REQUEST_STATE_VALUES))})`,
    ),
    check(
      "push_requests_git_commit_check",
      sql`${table.gitCommit} ~ '^[0-9a-f]{40}$'`,
    ),
    check(
      "push_requests_checkpoint_revision_check",
      sql`${table.checkpointRevision} >= 0`,
    ),
    check(
      "push_requests_target_branch_check",
      sql`${table.targetBranch} = 'agent/' || ${table.sessionId}::text OR ${table.targetBranch} ~ ('^agent/' || ${table.sessionId}::text || '-[a-z0-9][a-z0-9-]{0,39}$')`,
    ),
    check(
      "push_requests_decision_check",
      sql`(${table.state} = 'requested') = (${table.decidedAt} IS NULL) AND (${table.decidedAt} IS NULL) = (${table.decidedBy} IS NULL) AND (${table.decidedAt} IS NULL) = (${table.decisionReceiptId} IS NULL)`,
    ),
    // One open request per target: other repositories and branches of the
    // session may each have their own.
    uniqueIndex("push_requests_open_target_idx")
      .on(table.sessionId, table.repositoryId, table.targetBranch)
      .where(
        sql`${table.state} IN (${sql.raw(sqlList(OPEN_PUSH_REQUEST_STATES))})`,
      ),
    index("push_requests_session_created_idx").on(
      table.sessionId,
      table.createdAt,
    ),
    index("push_requests_approved_idx")
      .on(table.createdAt)
      .where(sql`${table.state} = 'approved'`),
    index("push_requests_pushing_lease_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.state} = 'pushing'`),
  ],
);

// What a `request_push` made inside a running turn asked for: "push what this
// turn ends with". The control-host's action-broker pins the turn's final
// checkpoint revision in the finalize transaction; the intent runner then
// makes the push request from that revision. The actor, approval basis and
// policy source are stored so the runner acts with the requester's authority
// and judges the gates again, never with more.
export const pushIntents = pgTable(
  "push_intents",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnId: bigint("turn_id", { mode: "number" })
      .notNull()
      .references(() => turns.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id").notNull(),
    repositoryId: text("repository_id").notNull(),
    targetBranch: text("target_branch").notNull(),
    // null is the checkpoint's snapshot (HEAD).
    sourceRef: text("source_ref"),
    status: text().notNull().default("deferred"),
    pinnedRevision: integer("pinned_revision"),
    pushRequestId: uuid("push_request_id").references(() => pushRequests.id),
    refusalCode: text("refusal_code"),
    actor: jsonb().notNull(),
    // `push`, or `push.primary` / `push.attached` from before the classes were
    // one; audit only, never read as a permission.
    approvalBasis: text("approval_basis"),
    policySource: text("policy_source"),
    pullRequest: jsonb("pull_request"),
    // The runner's lease: a claim token fences writes of a dropped claim.
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "push_intents_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(PUSH_INTENT_STATUS_VALUES))})`,
    ),
    check(
      "push_intents_refusal_check",
      sql`${table.refusalCode} IS NULL OR ${table.refusalCode} IN (${sql.raw(sqlList(PUSH_INTENT_REFUSAL_VALUES))})`,
    ),
    check(
      "push_intents_shape_check",
      sql`(${table.status} NOT IN ('pinned','requested') OR ${table.pinnedRevision} IS NOT NULL) AND ((${table.status} = 'requested') = (${table.pushRequestId} IS NOT NULL)) AND ((${table.status} IN ('failed','cancelled')) = (${table.refusalCode} IS NOT NULL))`,
    ),
    // One intent per turn and target: the same call again is the same row.
    // One target per turn and repository is enforced by `createDeferred`
    // under the session row lock, not by this index.
    uniqueIndex("push_intents_turn_target_idx").on(
      table.turnId,
      table.repositoryId,
      table.targetBranch,
    ),
    index("push_intents_session_idx").on(table.sessionId, table.createdAt),
    // The runner and the keep-set read the unfinished ones only.
    index("push_intents_open_idx")
      .on(table.status, table.createdAt)
      .where(
        sql`${table.status} IN (${sql.raw(sqlList(WAITING_PUSH_INTENT_STATUSES))})`,
      ),
  ],
);

// A repository the session's agent attached mid-session, one row per repository: a
// second call reads the row instead of attaching again. `pending` until a
// worker of the session reports the fetch; a failed one goes back to
// `pending` when asked again, with a new receipt.
export const sessionRepositoryAttachments = pgTable(
  "session_repository_attachments",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    // The attempt whose agent asked last.
    attemptId: text("attempt_id").notNull(),
    branch: text().notNull(),
    status: text().notNull(),
    gitCommit: text("git_commit"),
    failure: text(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.repositoryId] }),
    check(
      "session_repository_attachments_status_check",
      sql`${table.status} IN ('pending','attached','failed')`,
    ),
    check(
      "session_repository_attachments_settled_check",
      sql`(${table.status} = 'attached') = (${table.gitCommit} IS NOT NULL) AND (${table.status} = 'failed') = (${table.failure} IS NOT NULL) AND (${table.status} = 'pending') = (${table.settledAt} IS NULL)`,
    ),
    index("session_repository_attachments_pending_idx")
      .on(table.sessionId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

// The commit a session first fetched each attached repository at, written
// once and never moved: every later fetch of that repository in the session,
// a resume's included, takes this commit rather than the branch tip. Once a
// worker cannot fetch it again (`restore_failed_at`), the repository is not
// handed out until the agent attaches it anew, which drops this row.
export const sessionRepositoryPins = pgTable(
  "session_repository_pins",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    gitCommit: text("git_commit").notNull(),
    pinnedAt: timestamp("pinned_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    restoreFailedAt: timestamp("restore_failed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.repositoryId] }),
    check(
      "session_repository_pins_commit_check",
      sql`${table.gitCommit} ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`,
    ),
  ],
);

// A control request the worker has to act on, kept apart from the input FIFO.
// An interrupt names its turn and the attempt that turn is bound to — a running
// turn never moves to another attempt — and stays unsettled until that turn
// reaches a terminal, which settles the receipt in the same transaction.
export const controlIntents = pgTable(
  "control_intents",
  {
    id: uuid().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    kind: text().notNull(),
    targetTurnId: bigint("target_turn_id", { mode: "number" }).references(
      () => turns.id,
    ),
    attemptId: text("attempt_id"),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    // Only interrupt rows are ever written. A pause travels as the session's
    // `pausing` admission state and a terminate as executions.desired_state;
    // the two stay allowed only because narrowing the CHECK would cost a
    // migration for no row that exists.
    check(
      "control_intents_kind_check",
      sql`${table.kind} IN ('interrupt', 'pause', 'terminate')`,
    ),
    check(
      "control_intents_interrupt_target_check",
      sql`${table.kind} <> 'interrupt' OR (${table.targetTurnId} IS NOT NULL AND ${table.attemptId} IS NOT NULL)`,
    ),
    uniqueIndex("control_intents_receipt_uniq").on(table.receiptId),
    // Whether a person asked a turn to stop, settled or not: the egress check.
    index("control_intents_interrupt_turn_idx")
      .on(table.targetTurnId)
      .where(sql`${table.kind} = 'interrupt'`),
    // What pendingControl hands the attempt, and what a turn's terminal settles.
    index("control_intents_open_attempt_idx")
      .on(table.attemptId, table.issuedAt)
      .where(sql`${table.settledAt} IS NULL`),
    index("control_intents_open_turn_idx")
      .on(table.targetTurnId)
      .where(sql`${table.settledAt} IS NULL`),
  ],
);

export const checkpoints = pgTable(
  "checkpoints",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    revision: integer().notNull(),
    manifestRef: text("manifest_ref").notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    // The object store version finalize verified the manifest at; restore
    // reads exactly that one. Null when the deployment stores no versions.
    manifestVersion: text("manifest_version"),
    // Set only by a locked finalize (CheckpointPointer.versionsHeld).
    versionsHeld: boolean("versions_held").notNull().default(false),
    // CheckpointPointer.parentRevision: what a restore falls back along.
    parentRevision: integer("parent_revision"),
    // The transcript total the verified manifest pins, which the session
    // detail judges TRANSCRIPT_LIMIT on. Null for rows committed before it
    // was recorded.
    transcriptBytes: bigint("transcript_bytes", { mode: "number" }),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    committedAt: timestamp("committed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Set by checkpoint garbage collection before it deletes the
    // revision's objects: no restore reaches this revision any more, and a
    // backup leaves it out rather than fail on what is gone.
    collectedAt: timestamp("collected_at", { withTimezone: true }),
    // Set once a collection pass after collected_at deleted every object it
    // found; output usage counts the revision's outputs until then.
    objectsPurgedAt: timestamp("objects_purged_at", { withTimezone: true }),
    // The attempt's model.
    model: text(),
    // The verified manifest's RuntimeFingerprint, so a launch can pick an
    // image without reading the object store: the engine's own digest of the
    // run config. All four null on rows from before the columns, read as the
    // current image.
    runtimeEngine: text("runtime_engine"),
    runtimeSdkVersion: text("runtime_sdk_version"),
    runtimeCliVersion: text("runtime_cli_version"),
    runtimeProfileSha256: text("runtime_profile_sha256"),
    // The runtime config digest scheme of the image the committing attempt was
    // launched on; null when its launch assumed none, read as scheme 1.
    runtimeProfileScheme: integer("runtime_profile_scheme"),
    // Whether checkpoint_outputs holds what this revision's manifest names
    // under outputs. False on rows committed before it was recorded, whose
    // outputs no figure counts.
    outputsRecorded: boolean("outputs_recorded").notNull().default(false),
    // checkpointOutputsDigest of the manifest's out/ list, recorded with
    // outputs_recorded; null when it names no file or was not recorded.
    outputsDigest: text("outputs_digest"),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.revision] }),
    // Revisions whose outputs no figure counts yet, which installation usage
    // reports as incomplete.
    index("checkpoints_outputs_unrecorded_idx")
      .on(table.sessionId)
      .where(
        sql`${table.objectsPurgedAt} IS NULL AND NOT ${table.outputsRecorded}`,
      ),
  ],
);

// One row per API start that gave up the checkpoints an emptied object store
// lost (CHECKPOINT_OBJECTS_LOST=forget, accepted only on a test installation
// whose object store is LocalStack). /readyz and the console count the
// sessions of the rows no administrator has closed yet.
export const lostCheckpointNotices = pgTable(
  "lost_checkpoint_notices",
  {
    id: uuid().primaryKey().defaultRandom(),
    forgottenAt: timestamp("forgotten_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Every session whose checkpoints were given up, whether it now waits in
    // recovery_required or kept its state.
    sessionIds: jsonb("session_ids").$type<string[]>().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: uuid("closed_by").references(() => users.id),
  },
  (table) => [
    check(
      "lost_checkpoint_notices_session_ids_check",
      sql`jsonb_typeof(${table.sessionIds}) = 'array'`,
    ),
    check(
      "lost_checkpoint_notices_closed_check",
      sql`${table.closedBy} IS NULL OR ${table.closedAt} IS NOT NULL`,
    ),
  ],
);

// What `verify-restore` found when it asked, for one checkpoint, whether the
// image set that stays after an image change can restore it. A row binds
// to the manifest it read (`manifest_sha256`), the candidate digests it
// matched against, and the worker image it asked, so a re-pinned manifest or
// another image set is a checkpoint nobody has verified.
// `assert_checkpoint_restore_verified(retained)` is what the deleting migration
// calls with the content ids of the images that stay: every live checkpoint
// needs an `ok` as the latest check of one of them. It locks `checkpoints`
// until the calling transaction ends.
export const checkpointRestoreChecks = pgTable(
  "checkpoint_restore_check",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    // sha256 over the candidate digests offered to the restore, sorted.
    candidatesDigest: text("candidates_digest").notNull(),
    imageDigest: text("image_digest").notNull(),
    // The image's own runtime (engine, sdk, cli, digest scheme, restorable
    // schemes) as it printed it.
    imageRuntime: jsonb("image_runtime").$type<unknown>().notNull(),
    outcome: text().$type<"ok" | "mismatch" | "error">().notNull(),
    detail: text(),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "checkpoint_restore_check_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }),
    check(
      "checkpoint_restore_check_outcome_check",
      sql`${table.outcome} IN ('ok', 'mismatch', 'error')`,
    ),
    index("checkpoint_restore_check_latest_idx").on(
      table.sessionId,
      table.revision,
      table.checkedAt,
    ),
  ],
);

// A workspace bundle verification that passed, remembered so that the
// protected-commits answer does not start git again while nothing the pass
// depended on has changed (CheckpointStore.recordBundleVerdict).
// `verdict_key` names the verifier's version, every bundle of the chain and
// the commit; `prerequisite_revisions` are the checkpoints whose bundles the
// chain builds on. Rows are also deleted by a trigger this file cannot show,
// `checkpoints_forget_bundle_verdicts` (migration checkpoint_bundle_verdicts):
// when a checkpoint row is deleted, collected (`collected_at`) or re-pinned
// (`manifest_ref`, `manifest_sha256`, `manifest_version`), its verdict and
// every verdict that lists it as a prerequisite go.
export const checkpointBundleVerdicts = pgTable(
  "checkpoint_bundle_verdicts",
  {
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    verdictKey: text("verdict_key").notNull(),
    prerequisiteRevisions: integer("prerequisite_revisions").array().notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.revision] }),
    foreignKey({
      name: "checkpoint_bundle_verdicts_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }).onDelete("cascade"),
  ],
);

// Every output object a committed revision's manifest names, the ones it
// inherited included, so the bytes still kept are the distinct keys of the
// revisions garbage collection has not released.
export const checkpointOutputs = pgTable(
  "checkpoint_outputs",
  {
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    objectKey: text("object_key").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.sessionId, table.revision, table.objectKey],
    }),
    foreignKey({
      name: "checkpoint_outputs_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }),
    check("checkpoint_outputs_bytes_nonneg", sql`${table.bytes} >= 0`),
  ],
);

/**
 * checkpoint_outputs per object key, kept by the triggers on it and on
 * checkpoints (migration session_data_rollups): `bytes` the largest size
 * recorded, `live_refs` the revisions naming it whose objects are not purged
 * yet (kept while above 0), `first_at` the first naming revision's commit,
 * `released_at` the latest purge among them. Keys carry the session prefix.
 */
export const checkpointOutputObjects = pgTable(
  "checkpoint_output_objects",
  {
    sessionId: uuid("session_id").notNull(),
    objectKey: text("object_key").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    liveRefs: integer("live_refs").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.objectKey] }),
    index("checkpoint_output_objects_first_at_idx").on(table.firstAt),
    index("checkpoint_output_objects_released_at_idx")
      .on(table.releasedAt)
      .where(sql`${table.liveRefs} = 0`),
  ],
);

// The bytes of the kept keys above, in one row ('installation'), kept by the
// same triggers.
export const checkpointOutputTotals = pgTable(
  "checkpoint_output_totals",
  {
    scope: text().primaryKey(),
    keptBytes: bigint("kept_bytes", { mode: "number" }).notNull(),
  },
  (table) => [
    check("checkpoint_output_totals_kept_nonneg", sql`${table.keptBytes} >= 0`),
  ],
);

export const executions = pgTable(
  "executions",
  {
    id: text().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    backend: text().notNull(),
    providerRef: text("provider_ref"),
    launchOperationId: text("launch_operation_id"),
    generation: integer().notNull(),
    desiredState: text("desired_state").notNull(),
    observedState: text("observed_state").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("executions_launch_operation_id_uniq")
      .on(table.launchOperationId)
      .where(sql`${table.launchOperationId} IS NOT NULL`),
    index("executions_session_generation_idx").on(
      table.sessionId,
      table.generation,
    ),
  ],
);

// One worker binding to a session: the fenced identity every post-claim
// write carries (lease_epoch, execution_generation, auth_revision).
export const attempts = pgTable(
  "attempts",
  {
    id: text().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    executionId: text("execution_id").notNull(),
    leaseEpoch: integer("lease_epoch").notNull(),
    executionGeneration: integer("execution_generation").notNull(),
    authRevision: integer("auth_revision").notNull(),
    state: text().notNull(),
    leaseExpiresAt: timestamp("lease_expires_at", {
      withTimezone: true,
    }).notNull(),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    // The session's model when this attempt claimed it. The attempt runs it
    // to the end, so a model move takes effect at the next claim.
    model: text(),
    // When this attempt was handed its agent's memory folder to lay out, an
    // empty one too. Null for an attempt handed none: its turns hand nothing
    // in.
    memoryMountedAt: timestamp("memory_mounted_at", { withTimezone: true }),
  },
  (table) => [
    index("attempts_session_started_idx").on(table.sessionId, table.startedAt),
    // The lease-expiry sweep only ever looks at attempts still open, in
    // expiry order; ended ones accumulate and stay out of the index.
    index("attempts_open_lease_idx")
      .on(table.leaseExpiresAt, table.id)
      .where(sql`${table.state} NOT IN (${sqlLiterals(ENDED_ATTEMPT_STATES)})`),
  ],
);

// One Messages call the egress proxy metered, priced when it was
// recorded. Its cost is added to the session's in the same transaction, and
// the proxy's own id for the exchange keys it, so a report sent again after
// a lost answer is not counted twice. The attempt is the one the proxy's
// grant named, which may have ended since: the call was still made.
export const providerUsage = pgTable(
  "provider_usage",
  {
    exchangeId: text("exchange_id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    model: text().notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    cacheCreationInputTokens: bigint("cache_creation_input_tokens", {
      mode: "number",
    }).notNull(),
    cacheCreation1hInputTokens: bigint("cache_creation_1h_input_tokens", {
      mode: "number",
    }).notNull(),
    cacheReadInputTokens: bigint("cache_read_input_tokens", {
      mode: "number",
    }).notNull(),
    // What else the price rests on. Rows from before it say
    // `unknown`, as a report from a proxy that predates it does; they were
    // priced as standard with no tool fee.
    speed: text().notNull().default("unknown"),
    webSearchRequests: bigint("web_search_requests", { mode: "number" })
      .notNull()
      .default(0),
    webFetchRequests: bigint("web_fetch_requests", { mode: "number" })
      .notNull()
      .default(0),
    codeExecutionRequests: bigint("code_execution_requests", {
      mode: "number",
    })
      .notNull()
      .default(0),
    // Rows from before say `unknown`, as a report from a proxy that
    // predates it does; they were priced with no geo multiplier.
    inferenceGeo: text("inference_geo").notNull().default("unknown"),
    // The proxy estimated the call high because its answer did not say what
    // it used: a stream cut short, a body it could not read, or a usage that
    // named no token count.
    estimated: boolean().notNull(),
    // What was charged: the priced amount rounded up to the micro-dollar,
    // clamped to what the column holds. Exactly what the session got. 0
    // beside `unknown` is no amount, not a price of nothing.
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    // Whose rates won: the platform's tables or the LiteLLM snapshot
    // (`litellm`). `unknown`: neither prices the model, and the call has
    // no amount. `fallback`: rows from before the snapshot, which charged
    // such a model the highest rates the tables had. `unmetered`: the
    // session's connection declared `billing: none`, so the call cost nothing.
    pricedBy: text("priced_by").$type<PricedBy>().notNull(),
    // The model the request asked for, from the call's exchange row; null
    // when the report found none, and in rows from before. The call is
    // charged the dearer of it and `model`, the one that answered, or
    // nothing when either has no price.
    requestModel: text("request_model"),
    // The price data that settled the call (PRICE_VERSION); null before.
    priceVersion: text("price_version"),
    // Nothing prices the model asked for or the one that answered (the row
    // says `unknown`): a metered session calls no model after it. False in
    // every row from before.
    priceUnknown: boolean("price_unknown").notNull().default(false),
    // The answer's head, in ms from its request's going; null before it.
    firstHeaderMs: integer("first_header_ms"),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("provider_usage_session_idx").on(table.sessionId),
    // What an open sums to judge that limit: these rows alone.
    index("provider_usage_session_price_unknown_idx")
      .on(table.sessionId)
      .where(sql`${table.priceUnknown}`),
    check(
      "provider_usage_priced_by_check",
      sql`${table.pricedBy} IN ('table', 'litellm', 'unknown', 'fallback', 'unmetered')`,
    ),
    check("provider_usage_cost_usd_nonneg", sql`${table.costUsd} >= 0`),
  ],
);

// A provider call the egress proxy opened before calling upstream and that no
// usage report has settled yet. A report for the exchange deletes the row in
// its own transaction. Observation only: no limit reads it yet. No foreign
// keys: an insert would take KEY SHARE on the session and attempt rows, which
// the fence and the model cut lock in different orders, so an open could join a
// deadlock. The open reads the pair instead; nothing deletes sessions or
// attempts.
export const providerExchanges = pgTable(
  "provider_exchanges",
  {
    exchangeId: text("exchange_id").primaryKey(),
    sessionId: uuid("session_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    // What the request alone says the call may use: an estimate, not a
    // ceiling (cache-write premiums and tool fees are not in it).
    reserve: jsonb().$type<ProviderUsage>().notNull(),
    // The first insert's time; a renewal or a repeated open keeps it.
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", {
      withTimezone: true,
    }).notNull(),
    // When the reconciler logged the lease as expired; a renewal clears it.
    noticedAt: timestamp("noticed_at", { withTimezone: true }),
    // Set when the proxy said the provider never billed the call: the row stays
    // so a late open cannot count the reserve again, and no judgment counts it.
    releasedAt: timestamp("released_at", { withTimezone: true }),
    // The budget account the call is held on beside its session, and the
    // root kind it was charged as; the budget_reservations row of the same
    // call id holds the amounts. No kind: an open that named no account, held
    // by the session limit alone. A kind with no account: a key or an agent
    // with no team to charge. No foreign key, as above: the open already
    // holds the account row.
    budgetRootKind: text("budget_root_kind").$type<BudgetRootKind>(),
    budgetAccountId: uuid("budget_account_id").$type<BudgetAccountId>(),
    // What priced the reserve when the call opened, and with which price
    // data (PRICE_VERSION): `unknown` is a request for a model nothing
    // prices. Null in a row an older API opened and in a release's mark; an
    // open judges every held reserve again from `reserve`, never from these.
    pricedBy: text("priced_by").$type<PricedBy>(),
    priceVersion: text("price_version"),
  },
  (table) => [
    index("provider_exchanges_lease_idx").on(table.leaseExpiresAt),
    index("provider_exchanges_session_held_idx")
      .on(table.sessionId)
      .where(sql`${table.releasedAt} IS NULL`),
    check(
      "provider_exchanges_budget_root_kind_check",
      sql`${table.budgetRootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "provider_exchanges_budget_account_check",
      sql`${table.budgetAccountId} IS NULL OR ${table.budgetRootKind} IS NOT NULL`,
    ),
  ],
);

// What a provider last said it was too busy for, by connection and the model
// the call named: a 429 with a retry-after in seconds, as the egress proxy
// reported it. Times are the database's. Never deleted: the count is a
// counter the metrics read.
export const providerThrottles = pgTable(
  "provider_throttles",
  {
    connectionId: text("connection_id").notNull(),
    model: text().notNull(),
    throttledUntil: timestamp("throttled_until", {
      withTimezone: true,
    }).notNull(),
    lastThrottledAt: timestamp("last_throttled_at", {
      withTimezone: true,
    }).notNull(),
    throttledCount: bigint("throttled_count", { mode: "number" }).notNull(),
    firstThrottledAt: timestamp("first_throttled_at", {
      withTimezone: true,
    }).notNull(),
    // When the line's head was let out to try the provider after its last
    // 429; null until one is, and again at the next 429.
    probeOutAt: timestamp("probe_out_at", { withTimezone: true }),
    // All the input tokens a minute the provider's last 429 said it gives.
    minuteInputTokens: bigint("minute_input_tokens", { mode: "number" }),
    // When the line last let a call out; the next goes a send interval after.
    lastOutAt: timestamp("last_out_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.model] })],
);

// Model calls waiting their turn on a connection and model a provider held
// back: one row a caller's turn, named by a key that says nothing here.
// waiting_since is its first ask and stays through later tries; passed_at
// and the exchange are set while a call of it is out. The database's times.
export const providerCallLine = pgTable(
  "provider_call_line",
  {
    connectionId: text("connection_id").notNull(),
    model: text().notNull(),
    lineKey: text("line_key").notNull(),
    grade: text().$type<ProviderCallGrade>().notNull(),
    waitingSince: timestamp("waiting_since", { withTimezone: true }).notNull(),
    lastAskedAt: timestamp("last_asked_at", { withTimezone: true }).notNull(),
    passedAt: timestamp("passed_at", { withTimezone: true }),
    passedExchangeId: uuid("passed_exchange_id"),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.model, table.lineKey] }),
    index("provider_call_line_exchange_idx").on(table.passedExchangeId),
    check(
      "provider_call_line_grade_check",
      sql`${table.grade} IN ('first', 'second')`,
    ),
  ],
);

// A NaN cost passes `>= 0` (PostgreSQL sorts it above every number) and
// would turn a limit off; tokens past 2^53 lose precision where the limits
// are judged. Null passes both, as in any CHECK.
const budgetCostOk = (column: AnyPgColumn) =>
  sql`(${column} >= 0 AND ${column} <> 'NaN')`;
const budgetTokensOk = (column: AnyPgColumn) =>
  sql`${column} BETWEEN 0 AND ${sql.raw(String(Number.MAX_SAFE_INTEGER))}`;

// Budget limits an organization admin sets: one for every person in the
// workspace, one person's own in its place, one per agent team. An absent row
// is no limit, and so is a row with neither limit.
export const budgetLimits = pgTable(
  "budget_limits",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    subject: text().$type<BudgetLimitSubject>().notNull(),
    // The user or the member team; null for `person_default`. No foreign
    // key: the two kinds are different tables.
    subjectId: uuid("subject_id"),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" }),
    tokens: bigint({ mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("budget_limits_subject_key")
      .on(table.workspaceId, table.subject, table.subjectId)
      .nullsNotDistinct(),
    check(
      "budget_limits_subject_check",
      sql`${table.subject} IN (${sql.raw(sqlList(BUDGET_LIMIT_SUBJECT_VALUES))})`,
    ),
    check(
      "budget_limits_subject_id_check",
      sql`(${table.subject} = 'person_default') = (${table.subjectId} IS NULL)`,
    ),
    check(
      "budget_limits_nonneg_check",
      sql`${budgetCostOk(table.costUsd)} AND ${budgetTokensOk(table.tokens)}`,
    ),
  ],
);

// One account's month: a person's in a workspace, or an agent team's. Rows
// are made by the first reservation of the month (UTC), so a new month
// starts at zero. Spent and reserved are counted here alone, apart from
// provider_usage and its rollups.
export const budgetAccounts = pgTable(
  "budget_accounts",
  {
    id: uuid().$type<BudgetAccountId>().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    ownerKind: text("owner_kind").$type<BudgetOwnerKind>().notNull(),
    // The user or the member team. No foreign key, as above.
    ownerId: uuid("owner_id").notNull(),
    // The first day of the month, UTC.
    periodStart: date("period_start", { mode: "string" }).notNull(),
    spentCostUsd: numeric("spent_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    spentTokens: bigint("spent_tokens", { mode: "number" })
      .notNull()
      .default(0),
    reservedCostUsd: numeric("reserved_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    reservedTokens: bigint("reserved_tokens", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("budget_accounts_owner_period_key").on(
      table.workspaceId,
      table.ownerKind,
      table.ownerId,
      table.periodStart,
    ),
    check(
      "budget_accounts_owner_kind_check",
      sql`${table.ownerKind} IN (${sql.raw(sqlList(BUDGET_OWNER_KIND_VALUES))})`,
    ),
    check(
      "budget_accounts_period_check",
      sql`extract(day from ${table.periodStart}) = 1`,
    ),
    check(
      "budget_accounts_nonneg_check",
      sql`${budgetCostOk(table.spentCostUsd)} AND ${budgetTokensOk(table.spentTokens)} AND ${budgetCostOk(table.reservedCostUsd)} AND ${budgetTokensOk(table.reservedTokens)}`,
    ),
  ],
);

// One call's reservation, by the call's id. A call with no account to
// charge (a key of an agent with no team) is kept all the same, with its
// root kind. A settled or released row stays, so the same id does not
// count twice. unknown_at marks a reserved row whose call was used and not
// reported within its lease: still held. Older images ignore the column and
// settle or release the row as reserved. An operator resolves such a row,
// or the reconciler once its call can no longer run (resolution `estimated`):
// settled_* is then what it charged, and resolution says which way.
export const budgetReservations = pgTable(
  "budget_reservations",
  {
    callId: text("call_id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    accountId: uuid("account_id")
      .$type<BudgetAccountId>()
      .references(() => budgetAccounts.id),
    rootKind: text("root_kind").$type<BudgetRootKind>().notNull(),
    // The connection bills nothing: the costs stay 0 and only tokens count.
    unmetered: boolean().notNull(),
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    tokens: bigint({ mode: "number" }).notNull(),
    state: text().$type<BudgetReservationState>().notNull().default("reserved"),
    settledCostUsd: numeric("settled_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }),
    settledTokens: bigint("settled_tokens", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    unknownAt: timestamp("unknown_at", { withTimezone: true }),
    resolution: text().$type<BudgetUnknownResolution>(),
  },
  (table) => [
    index("budget_reservations_account_idx").on(table.accountId),
    index("budget_reservations_unknown_idx")
      .on(table.accountId)
      .where(
        sql`${table.state} = 'reserved' AND ${table.unknownAt} IS NOT NULL`,
      ),
    check(
      "budget_reservations_root_kind_check",
      sql`${table.rootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "budget_reservations_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(BUDGET_RESERVATION_STATE_VALUES))})`,
    ),
    check(
      "budget_reservations_ended_check",
      sql`(${table.state} = 'reserved') = (${table.endedAt} IS NULL)`,
    ),
    check(
      "budget_reservations_settled_check",
      sql`CASE WHEN ${table.state} IN ('settled', 'resolved') THEN ${table.settledCostUsd} IS NOT NULL AND ${table.settledTokens} IS NOT NULL ELSE ${table.settledCostUsd} IS NULL AND ${table.settledTokens} IS NULL END`,
    ),
    check(
      "budget_reservations_resolution_check",
      sql`(${table.state} = 'resolved') = (${table.resolution} IS NOT NULL) AND ${table.resolution} IN (${sql.raw(sqlList(BUDGET_UNKNOWN_RESOLUTION_VALUES))})`,
    ),
    check(
      "budget_reservations_nonneg_check",
      sql`${budgetCostOk(table.costUsd)} AND ${budgetTokensOk(table.tokens)} AND ${budgetCostOk(table.settledCostUsd)} AND ${budgetTokensOk(table.settledTokens)}`,
    ),
    check(
      "budget_reservations_unmetered_check",
      sql`NOT ${table.unmetered} OR (${table.costUsd} = 0 AND coalesce(${table.settledCostUsd}, 0) = 0)`,
    ),
  ],
);

// The one adjustment of a reservation an operator resolved, written when its
// late report came: the report's amount and its difference from what the
// resolve charged, added to the spent of the reservation's own account and
// month, however long ago that was. Keyed by the call, so a report repeated
// adds nothing more.
export const budgetAdjustments = pgTable(
  "budget_adjustments",
  {
    callId: text("call_id")
      .primaryKey()
      .references(() => budgetReservations.callId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    accountId: uuid("account_id")
      .$type<BudgetAccountId>()
      .references(() => budgetAccounts.id),
    reportedCostUsd: numeric("reported_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    reportedTokens: bigint("reported_tokens", { mode: "number" }).notNull(),
    // Signed: negative gives back part of what the resolve charged.
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    tokens: bigint({ mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("budget_adjustments_account_idx").on(table.accountId),
    check(
      "budget_adjustments_amount_check",
      sql`${budgetCostOk(table.reportedCostUsd)} AND ${budgetTokensOk(table.reportedTokens)} AND ${table.costUsd} <> 'NaN' AND ${table.tokens} BETWEEN -9007199254740991 AND 9007199254740991`,
    ),
  ],
);

// A provider call that serves no session (a conversation's), from the
// token's issue to its usage report. Only what the reservation needs: the
// account side is the budget_reservations row whose call_id is this id.
// The token is kept as its hash alone.
export const conversationCalls = pgTable(
  "conversation_calls",
  {
    id: uuid().$type<ConversationCallId>().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    tokenHash: bytea("token_hash").notNull(),
    // Whose request it serves, as the reservation was charged; the person
    // when there is one (a personal key's maker for a key).
    rootKind: text("root_kind").$type<BudgetRootKind>().notNull(),
    requesterUserId: uuid("requester_user_id"),
    // The one request the token covers.
    connectionId: text("connection_id").notNull(),
    path: text().notNull(),
    model: text().notNull(),
    maxTokens: integer("max_tokens").notNull(),
    maxRequestBytes: integer("max_request_bytes").notNull(),
    state: text().$type<ConversationCallState>().notNull().default("reserved"),
    // The exchange the first grant bound the token to.
    exchangeId: text("exchange_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // What the report said and what it was settled at.
    usage: jsonb().$type<ProviderUsage>(),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" }),
    tokens: bigint({ mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // What priced the model the call was issued for, written when it is held,
    // and what settled it, written by the report: an older image writes
    // neither, and one that settles leaves priced_by null. A call marked
    // unknown refuses every further metered call of its account (or, with
    // none, its agent) for the month.
    reservePricedBy:
      text("reserve_priced_by").$type<Exclude<PricedBy, "fallback">>(),
    pricedBy: text("priced_by").$type<Exclude<PricedBy, "fallback">>(),
    // In flight past the lease with no report: its end is unknown, still
    // held. Older images ignore it and treat the row as in flight.
    unknownAt: timestamp("unknown_at", { withTimezone: true }),
    // What the call is for. All empty on a row an image from before these
    // columns issued; a call with a key has the rest but its topic and release.
    conversationId: uuid("conversation_id").$type<ConversationId>(),
    // Emptied when the buffer drops the topic; the call stays.
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    callClass: text("call_class").$type<ConversationCallClass>(),
    // The agent's active release when the call was issued.
    releaseId: text("release_id"),
    callKey: text("call_key").$type<ConversationCallKey>(),
    // A retry keeps the key and takes the next attempt.
    attempt: integer(),
    // Its 429 kept from the engine and asked again: not in its turn's count.
    askedAgain: boolean("asked_again"),
    // An m2 call's turn, of which a turn has many. Emptied when an admin
    // deletes the turn; the call stays.
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
  },
  (table) => [
    uniqueIndex("conversation_calls_token_uniq").on(table.tokenHash),
    uniqueIndex("conversation_calls_exchange_uniq").on(table.exchangeId),
    index("conversation_calls_reserved_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'reserved'`),
    index("conversation_calls_in_flight_started_idx")
      .on(table.startedAt)
      .where(sql`${table.state} = 'in_flight' AND ${table.unknownAt} IS NULL`),
    // Nulls are distinct, so the rows with no key never collide.
    uniqueIndex("conversation_calls_call_key_uniq").on(
      table.agentId,
      table.callKey,
      table.attempt,
    ),
    // The calls in progress an issue counts (holdConversationCallLimitsIn),
    // all of the call's own agent.
    index("conversation_calls_agent_open_idx")
      .on(table.agentId)
      .where(sql`${table.state} IN ('reserved', 'in_flight')`),
    // The usage reads' period range; an installation's has no workspace to
    // lead with.
    index("conversation_calls_period_idx")
      .on(table.createdAt)
      .where(sql`${table.state} <> 'released'`),
    // For the topic FK's ON DELETE, so dropping a topic reads no other row.
    index("conversation_calls_topic_idx")
      .on(table.topicId)
      .where(sql`${table.topicId} IS NOT NULL`),
    foreignKey({
      name: "conversation_calls_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "conversation_calls_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }).onDelete("set null"),
    foreignKey({
      name: "conversation_calls_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "conversation_calls_conversation_turn_fk",
      columns: [table.conversationTurnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("set null"),
    index("conversation_calls_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    check(
      "conversation_calls_priced_by_check",
      sql`${table.reservePricedBy} IN ('table', 'litellm', 'unknown', 'unmetered') AND ${table.pricedBy} IN ('table', 'litellm', 'unknown', 'unmetered')`,
    ),
    check(
      "conversation_calls_conversation_turn_check",
      sql`${table.conversationTurnId} IS NULL OR COALESCE(${table.callClass} = 'm2', false)`,
    ),
    check(
      "conversation_calls_call_class_check",
      sql`${table.callClass} IN (${sql.raw(sqlList(CONVERSATION_CALL_CLASS_VALUES))})`,
    ),
    // A key names its class, as conversationCallKeySchema reads it.
    check(
      "conversation_calls_call_key_check",
      sql`CASE WHEN ${table.callKey} IS NULL
        THEN ${table.conversationId} IS NULL AND ${table.topicId} IS NULL AND ${table.callClass} IS NULL AND ${table.releaseId} IS NULL AND ${table.attempt} IS NULL
        ELSE ${table.conversationId} IS NOT NULL AND ${table.callClass} IS NOT NULL AND ${table.attempt} IS NOT NULL AND ${table.attempt} >= 1 AND ${table.callKey} ~ ('^[A-Za-z0-9_-]{1,128}:' || ${table.callClass} || '$')
      END`,
    ),
    check(
      "conversation_calls_root_kind_check",
      sql`${table.rootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "conversation_calls_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(CONVERSATION_CALL_STATE_VALUES))})`,
    ),
    check(
      "conversation_calls_limits_check",
      sql`${table.maxTokens} > 0 AND ${table.maxRequestBytes} > 0`,
    ),
    // Each state with exactly the columns it has reached: bound once used,
    // ended once settled or released, priced once settled.
    check(
      "conversation_calls_state_columns_check",
      sql`CASE ${table.state}
        WHEN 'reserved' THEN ${table.exchangeId} IS NULL AND ${table.startedAt} IS NULL AND ${table.endedAt} IS NULL AND ${table.usage} IS NULL
        WHEN 'in_flight' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NULL AND ${table.usage} IS NULL
        WHEN 'settled' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NOT NULL
        WHEN 'resolved' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NULL
        WHEN 'timed_out' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NULL
        ELSE ${table.exchangeId} IS NULL AND ${table.startedAt} IS NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NULL
      END`,
    ),
    check(
      "conversation_calls_settled_check",
      sql`(${table.state} = 'settled') = (${table.costUsd} IS NOT NULL AND ${table.tokens} IS NOT NULL)`,
    ),
    check(
      "conversation_calls_nonneg_check",
      sql`${budgetCostOk(table.costUsd)} AND ${budgetTokensOk(table.tokens)}`,
    ),
  ],
);

// provider_usage summed per session and model by the provider_usage insert
// trigger (migration usage_breakdown_rollup), so the usage breakdown reads a row per pair
// instead of every call. The session's created_at and agent are copied for
// the period filter and the grouping; neither changes after the session is
// created. No foreign keys: rows only come from provider_usage, which holds
// the session's, and adding one would block session writes for the whole
// migration.
export const sessionModelUsage = pgTable(
  "session_model_usage",
  {
    sessionId: uuid("session_id").notNull(),
    model: text().notNull(),
    sessionCreatedAt: timestamp("session_created_at", {
      withTimezone: true,
    }).notNull(),
    agentId: uuid("agent_id"),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    cacheReadInputTokens: bigint("cache_read_input_tokens", {
      mode: "number",
    }).notNull(),
    cacheCreationInputTokens: bigint("cache_creation_input_tokens", {
      mode: "number",
    }).notNull(),
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.model] }),
    index("session_model_usage_created_at_idx").on(table.sessionCreatedAt),
  ],
);

// provider_usage summed per model and pricing by its insert, delete and
// truncate triggers (migration session_data_rollups), for the platform
// metrics. Unbounded numerics: the sums of every call an installation ever
// made, exactly as sum() over provider_usage gives them.
export const providerUsageTotals = pgTable(
  "provider_usage_totals",
  {
    model: text().notNull(),
    pricedBy: text("priced_by").notNull(),
    calls: bigint({ mode: "number" }).notNull(),
    inputTokens: numeric("input_tokens").notNull(),
    outputTokens: numeric("output_tokens").notNull(),
    cacheReadInputTokens: numeric("cache_read_input_tokens").notNull(),
    cacheCreationInputTokens: numeric("cache_creation_input_tokens").notNull(),
    costUsd: numeric("cost_usd").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.model, table.pricedBy] })],
);

// The part of a session's cost_usd no metered call explains: the engine's
// turn totals from before provider_usage. Written once by migration usage_breakdown_rollup;
// a call adds to cost_usd and to its own sum alike, so the difference stays
// put and new sessions never get a row. No foreign key, as above.
export const sessionPreMeteringCost = pgTable(
  "session_pre_metering_cost",
  {
    sessionId: uuid("session_id").primaryKey(),
    sessionCreatedAt: timestamp("session_created_at", {
      withTimezone: true,
    }).notNull(),
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
  },
  (table) => [
    index("session_pre_metering_cost_created_at_idx").on(
      table.sessionCreatedAt,
    ),
  ],
);

// The one launch registry: a row is the reserved slot, and it carries the
// hash of the one-time nonce the worker trades for its binding. The row is
// written when the slot is taken; the nonce columns stay null until a
// container is actually created for it, so a reservation nobody launched
// hands out no credential at all.
export const workerLaunches = pgTable(
  "worker_launches",
  {
    executionId: text("execution_id").primaryKey(),
    generation: integer().notNull(),
    partition: text().notNull().default("default"),
    // Set when the launch was started for one particular session, which is
    // what a backend that mounts a session's workspace into the container
    // does. The claim is then pinned to it instead of taking the partition's
    // head, so an execution built for B can never run A.
    sessionId: uuid("session_id").references(() => sessions.id),
    backend: text().notNull(),
    // Null until the credential is issued. A null never matches a lookup by
    // hash, which is what makes an unlaunched reservation unclaimable.
    nonceHash: bytea("nonce_hash").unique(),
    nonceExpiresAt: timestamp("nonce_expires_at", { withTimezone: true }),
    claimedAttemptId: text("claimed_attempt_id").references(() => attempts.id),
    // Set before the scheduler tears the resource down to rebuild it from
    // the same intent; cleared once the rebuilt one is observed up. A
    // teardown that half happens, or a host that dies mid-way, leaves it
    // set, and that is what keeps the next pass from reading the stopped
    // resource as an ordinary exit.
    replacementReason: text("replacement_reason"),
    // Replacements ever requested for this launch; never reset, so the
    // scheduler's limit holds across settle-and-request-again cycles.
    replacementCount: integer("replacement_count").notNull().default(0),
    // What the launch runs for as long as it lives: the image pinned when it
    // was reserved and the limits it was reserved with. Null on a launch
    // reserved before they were stored, which runs on current settings.
    image: text(),
    resources: jsonb(),
    // The combination the scheduler was told `image` runs, which the claim
    // is held to. All null on a launch reserved without one.
    runtimeEngine: text("runtime_engine"),
    runtimeSdkVersion: text("runtime_sdk_version"),
    runtimeCliVersion: text("runtime_cli_version"),
    runtimeProfileScheme: integer("runtime_profile_scheme"),
    // Launch attempts that failed before any worker bound: a create or start
    // the provider refused, or a resource that exited unclaimed. Never reset,
    // so a launch that keeps failing reaches the scheduler's limit and gives
    // its slot back instead of holding it forever.
    launchFailureCount: integer("launch_failure_count").notNull().default(0),
    // Attempts whose outcome was recorded, success or failure. A failure is
    // fenced on it, so one reported by a pass that lost its lock mid-ensure
    // cannot revoke what a later pass has since launched.
    launchAttempts: integer("launch_attempts").notNull().default(0),
    // No attempt before this, on the database clock; null when none failed
    // or the launch was given up on.
    launchRetryAt: timestamp("launch_retry_at", { withTimezone: true }),
    lastLaunchError: text("last_launch_error"),
    // When a pass first found the launch's resource waiting for room no node
    // has (a Pod marked Unschedulable), on the database clock, and the
    // provider's latest words for it; both null while it is not waiting.
    capacityWaitSince: timestamp("capacity_wait_since", { withTimezone: true }),
    capacityWaitMessage: text("capacity_wait_message"),
    // When the scheduler first asked the worker this launch bound to drain,
    // because its resource no longer meets the isolation contract.
    // From then on the worker is handed no new turn; the replacement waits
    // for the one it runs, up to a deadline counted from here.
    drainRequestedAt: timestamp("drain_requested_at", { withTimezone: true }),
    slotReservedAt: timestamp("slot_reserved_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    slotReleasedAt: timestamp("slot_released_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Whose share and which line the launch was reserved for; null on a
    // launch reserved before it was kept.
    queueOwner: text("queue_owner").$type<QueueOwnerKey>(),
    queueSource: text("queue_source").$type<QueueSourceKey>(),
  },
  (table) => [
    // An owner's latest launch, and when the owner last gave a seat back.
    index("worker_launches_owner_reserved_idx").on(
      table.queueOwner,
      table.slotReservedAt.desc(),
    ),
    index("worker_launches_owner_released_idx").on(
      table.queueOwner,
      table.slotReleasedAt.desc(),
    ),
    index("worker_launches_open_slot_idx")
      .on(table.partition)
      .where(sql`${table.slotReleasedAt} IS NULL`),
    // Every reservation asks whether this session already holds a launch.
    index("worker_launches_open_session_idx")
      .on(table.sessionId)
      .where(
        sql`${table.slotReleasedAt} IS NULL AND ${table.sessionId} IS NOT NULL`,
      ),
    check(
      "worker_launches_replacement_reason_check",
      sql`${table.replacementReason} IS NULL OR ${table.replacementReason} IN ('credential_mismatch', 'nonce_expired', 'spec_mismatch', 'stale_isolation')`,
    ),
    check(
      "worker_launches_replacement_count_check",
      sql`${table.replacementCount} >= 0`,
    ),
    check(
      "worker_launches_launch_spec_check",
      sql`(${table.image} IS NULL) = (${table.resources} IS NULL)`,
    ),
    check(
      "worker_launches_launch_failure_count_check",
      sql`${table.launchFailureCount} >= 0`,
    ),
    check(
      "worker_launches_launch_attempts_check",
      sql`${table.launchAttempts} >= 0`,
    ),
  ],
);

// One row per minute a scheduling pass ran, on the database's clock: a
// minute with no row is a minute no pass finished.
export const executionQueueSamples = pgTable("execution_queue_samples", {
  minute: timestamp({ withTimezone: true }).primaryKey(),
  sessionsInLine: integer("sessions_in_line").notNull(),
  executionSlotsUsed: integer("execution_slots_used").notNull(),
  executionSlotLimit: integer("execution_slot_limit").notNull(),
});

// The slot count each scheduler pass writes and the API reads, and why. One
// row (id always true); machine columns are null unless it came from them.
export const executionSeats = pgTable(
  "execution_seats",
  {
    id: boolean().primaryKey().default(true),
    seats: integer().notNull(),
    basis: text().$type<ExecutionSeatsBasis>().notNull(),
    memoryBytes: bigint("memory_bytes", { mode: "number" }),
    cpus: integer(),
    seatMemoryBytes: bigint("seat_memory_bytes", { mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("execution_seats_single_row_check", sql`${table.id}`),
    check("execution_seats_seats_check", sql`${table.seats} >= 0`),
    check(
      "execution_seats_basis_check",
      sql`${table.basis} IN (${sqlLiterals(EXECUTION_SEATS_BASIS_VALUES)})`,
    ),
  ],
);

// A pinned worker image whose worker claimed under another combination than
// its launch assumed: the configured runtime is wrong for it. The scheduler
// launches nothing on the image under that assumption again; correcting
// the configured runtime is the way out, so the key holds the assumption.
export const workerImageRefusals = pgTable(
  "worker_image_refusals",
  {
    image: text().notNull(),
    assumedEngine: text("assumed_engine").notNull(),
    assumedSdkVersion: text("assumed_sdk_version").notNull(),
    assumedCliVersion: text("assumed_cli_version").notNull(),
    assumedProfileScheme: integer("assumed_profile_scheme").notNull(),
    // What the worker said it runs, as it said it; for the operator only.
    claimed: jsonb().notNull(),
    executionId: text("execution_id").notNull(),
    refusedAt: timestamp("refused_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "worker_image_refusals_pkey",
      columns: [
        table.image,
        table.assumedEngine,
        table.assumedSdkVersion,
        table.assumedCliVersion,
        table.assumedProfileScheme,
      ],
    }),
  ],
);

// Tokens handed out by bootstrapClaim; only their hashes are stored. Each
// attempt holds one live token per purpose: `gateway` authenticates the
// worker's own calls, `provider` and `repository` the egress proxy's credential
// routes, `object_store` its object store route, and `mcp` the remote MCP route
// of a session whose agent release names a server (only then is one issued),
// and `packages` its package registry route. `egress_report` opens nothing: the
// engine's proxy variables carry it so the forward proxy can say which attempt
// it turned away (`egress_denials`). All of them are issued, extended and
// revoked together, and a token only ever works for its own purpose.
export const workerCredentials = pgTable(
  "worker_credentials",
  {
    tokenHash: bytea("token_hash").primaryKey(),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    purpose: text("purpose").notNull().default("gateway"),
    // What an egress token was issued against: the session's spec digest, the
    // repository binding or the session's object prefix at claim time. A catalog entry that moved since
    // (a restart with an edited config) no longer matches, and the proxy is
    // refused rather than sent somewhere the attempt never agreed to.
    binding: text("binding"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Every heartbeat extends the attempt's live credential, and revoked
    // rows are kept as history, so that lookup needs its own index.
    index("worker_credentials_live_idx")
      .on(table.attemptId)
      .where(sql`${table.revokedAt} IS NULL`),
    uniqueIndex("worker_credentials_live_purpose_idx")
      .on(table.attemptId, table.purpose)
      .where(sql`${table.revokedAt} IS NULL`),
    check(
      "worker_credentials_purpose_check",
      sql`${table.purpose} IN ('gateway', 'provider', 'repository', 'object_store', 'mcp', 'packages', 'egress_report')`,
    ),
    check(
      "worker_credentials_binding_check",
      sql`(${table.purpose} = 'gateway') = (${table.binding} IS NULL)`,
    ),
  ],
);

// A destination the forward proxy refused an attempt's engine, reported with
// its `egress_report` token: host and port only (no path seen in a tunnel),
// one row per turn (null outside one) and host:port, EGRESS_DENIALS_PER_ATTEMPT
// at most, kept past the attempt for audit retention (expireEgressDenials).
export const egressDenials = pgTable(
  "egress_denials",
  {
    id: uuid().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    host: text().notNull(),
    port: integer().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("egress_denials_turn_host_key")
      .on(table.attemptId, table.turnId, table.host, table.port)
      .nullsNotDistinct(),
    check("egress_denials_port_check", sql`${table.port} BETWEEN 1 AND 65535`),
    index("egress_denials_created_at_idx").on(table.createdAt),
    index("egress_denials_session_idx").on(table.sessionId, table.createdAt),
  ],
);

// What a running component said its own interface addresses are: every one
// of them, on whatever network, where a name the API resolves answers with
// one. A row per process, replaced by that process alone and read for five
// minutes after its last report; nothing a report says takes another row
// away. Held off every upstream registered as on the internal network
// (apps/control-host/src/api/installation-hosts.ts). `stopped_at` is set
// by a process on its way out: its addresses stay held off, and the row no
// longer stands for whatever answers at them. `inspected` is no process's
// own: what the scheduler read of the containers that report nothing.
export const installationComponentAddresses = pgTable(
  "installation_component_addresses",
  {
    instanceId: uuid("instance_id").primaryKey(),
    component: text().notNull(),
    addresses: text().array().notNull(),
    reportedAt: timestamp("reported_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "installation_component_addresses_component_check",
      sql`${table.component} IN ('api', 'egress-proxy', 'scheduler', 'reconciler', 'slack', 'inspected')`,
    ),
  ],
);

// Nothing reads or writes it any more. It stays one release so an API from the
// release before, still beating during a rolling upgrade, finds the table its
// heartbeat writes; a later migration drops it.
export const workers = pgTable("workers", {
  podId: text("pod_id").primaryKey(),
  lastSeen: timestamp("last_seen", { withTimezone: true })
    .notNull()
    .defaultNow(),
  leaseExpiresAt: timestamp("lease_expires_at", {
    withTimezone: true,
  }).notNull(),
});

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid().primaryKey(),
    keyHash: bytea("key_hash").notNull().unique(),
    ownerId: text("owner_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Null on legacy keys: they predate workspaces and are not backfilled. */
    workspaceId: uuid("workspace_id").references(() => workspaces.id),
    /** Null on a key from before scopes: it holds none. */
    scopes: text().array(),
    // personal: a member's own; agent: one agent's; operator: issued by the
    // key CLI to an owner partition outside any workspace.
    kind: text().notNull(),
    name: text(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** An agent key's agent, whose sessions it reaches and nothing else. */
    agentId: uuid("agent_id"),
    // Unindexed so the throttled touch stays a HOT update (touchApiKey).
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "api_keys_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    index("api_keys_agent_idx")
      .on(table.agentId)
      .where(sql`${table.agentId} IS NOT NULL`),
    // A person's key carries their authority, never an agent's.
    check(
      "api_keys_agent_check",
      sql`(${table.kind} = 'agent') = (${table.agentId} IS NOT NULL) AND (${table.kind} <> 'agent' OR ${table.workspaceId} IS NOT NULL)`,
    ),
    // No key reaches a whole workspace as itself.
    check(
      "api_keys_operator_check",
      sql`${table.kind} <> 'operator' OR ${table.workspaceId} IS NULL`,
    ),
    check(
      "api_keys_name_check",
      sql`${table.name} IS NULL OR (char_length(${table.name}) BETWEEN 1 AND 64 AND ${table.name} = btrim(${table.name}))`,
    ),
    index("api_keys_workspace_idx")
      .on(table.workspaceId)
      .where(sql`${table.workspaceId} IS NOT NULL`),
    index("api_keys_personal_creator_idx")
      .on(table.createdByUserId)
      .where(sql`${table.kind} = 'personal'`),
    check(
      "api_keys_kind_check",
      sql`${table.kind} IN ('personal', 'agent', 'operator')`,
    ),
    check(
      "api_keys_personal_check",
      sql`${table.kind} <> 'personal' OR (${table.createdByUserId} IS NOT NULL AND ${table.workspaceId} IS NOT NULL)`,
    ),
    // Same vocabulary as grants.scopes, which may only narrow a key's.
    check(
      "api_keys_scopes_check",
      sql`${table.scopes} IS NULL OR (${oneDimensional(table.scopes)} AND ${table.scopes} <@ ${SESSION_SCOPES_SQL})`,
    ),
  ],
);

export const AGENT_ACTIVATION_EVENT_KINDS = [
  "release_created",
  "activated",
] as const;

// Mirror contracts' CREDENTIAL_BINDING_TARGET_VALUES and CREDENTIAL_REF
// pattern; schema.test.ts asserts they agree.
export const CREDENTIAL_BINDING_TARGETS = ["agent", "agent_identity"] as const;
export const CREDENTIAL_REF_PATTERN = "^[a-z0-9][a-z0-9._:/-]{0,127}$";

// Versions, releases and activation events are insert-only (migration 0139
// triggers); a release's approval is set once, by its first activation, and
// its spec columns once, from NULL (migration 0255).
export const agents = pgTable(
  "agents",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    slug: text().notNull(),
    name: text().notNull(),
    /** On the row like `name`, so editing it mints no version. */
    description: text(),
    status: text().notNull().default("active"),
    activeReleaseId: text("active_release_id"),
    activationRevision: integer("activation_revision").notNull().default(-1),
    slackMentionOnly: boolean("slack_mention_only").notNull().default(true),
    /** `CONVERSATION_ROLLOUT_VALUES`; `off` until the layer is switched on. */
    conversationRollout: text("conversation_rollout")
      .$type<"off" | "shadow" | "on">()
      .notNull()
      .default("off"),
    /** Slack bot users whose direct mention the agent answers; empty for none. */
    slackAllowedBotUserIds: text("slack_allowed_bot_user_ids")
      .array()
      .notNull()
      .default([]),
    /** Read at every GitHub token request, so turning it off is immediate. */
    githubEnabled: boolean("github_enabled").notNull().default(true),
    /**
     * Whether the agent's sessions reach the public package registries
     * (npm, RubyGems, Go). Read at every registry request, so turning it off
     * is immediate. Agents from before the switch kept theirs on.
     */
    packagesEnabled: boolean("packages_enabled").notNull().default(false),
    autoModelMigration: boolean("auto_model_migration").notNull().default(true),
    dmEnabled: boolean("dm_enabled").notNull().default(true),
    /**
     * `MEMORY_ACCESS_VALUES`: whether the agent's memory folder is mounted and
     * harvested. On the row like `name`, so a change mints no version.
     */
    memoryAccess: text("memory_access").notNull().default("off"),
    /** Its leads administer the agent. An agent is never without one. */
    managingTeamId: uuid("managing_team_id").notNull(),
    /**
     * When a pass first saw the agent with no one live to administer it;
     * cleared once someone is.
     */
    ownerlessSince: timestamp("ownerless_since", { withTimezone: true }),
    /** Counts the intents to change behavior; a stale result is told apart by it. */
    behaviorRevision: integer("behavior_revision").notNull().default(0),
    /**
     * A saved change not yet active: the card version and the connection,
     * filled and cleared together. `draft_failure` says why it did not apply.
     */
    draftVersionId: uuid("draft_version_id"),
    draftConnectionId: text("draft_connection_id"),
    draftFailure: text("draft_failure"),
    /**
     * The last automatic model move that failed, written together: the
     * activation revision it tried to move from, why, and when. It counts
     * only while `activation_revision` is still that one, whichever image
     * activated since; this one also clears them on activation.
     */
    modelMigrationFailedRevision: integer("model_migration_failed_revision"),
    modelMigrationFailure: text("model_migration_failure"),
    modelMigrationFailedAt: timestamp("model_migration_failed_at", {
      withTimezone: true,
    }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Set by a delete; the row is kept and every agent read skips it. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id),
  },
  (table) => [
    // A deleted agent's slug is free for a new one.
    uniqueIndex("agents_workspace_slug_idx")
      .on(table.workspaceId, table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "agents_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL) AND (${table.deletedAt} IS NULL OR ${table.status} = 'archived')`,
    ),
    foreignKey({
      name: "agents_draft_version_fk",
      columns: [table.id, table.draftVersionId],
      foreignColumns: [agentVersions.agentId, agentVersions.id],
    }),
    check(
      "agents_behavior_revision_check",
      sql`${table.behaviorRevision} >= 0`,
    ),
    check(
      "agents_draft_check",
      sql`(${table.draftVersionId} IS NULL) = (${table.draftConnectionId} IS NULL) AND (${table.draftFailure} IS NULL OR ${table.draftVersionId} IS NOT NULL)`,
    ),
    foreignKey({
      name: "agents_managing_team_fk",
      columns: [table.workspaceId, table.managingTeamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    // A team's archive looks for the agents it manages.
    index("agents_managing_team_idx").on(table.managingTeamId),
    // What agent_admins and api_keys reference, so neither can name another
    // workspace's agent.
    unique("agents_workspace_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "agents_active_release_fk",
      columns: [table.id, table.activeReleaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    check(
      "agents_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(AGENT_STATUS_VALUES))})`,
    ),
    check(
      "agents_memory_access_check",
      sql`${table.memoryAccess} IN (${sqlLiterals(MEMORY_ACCESS_VALUES)})`,
    ),
    check(
      "agents_conversation_rollout_check",
      sql`${table.conversationRollout} IN (${sql.raw(sqlList(CONVERSATION_ROLLOUT_VALUES))})`,
    ),
    check(
      "agents_slug_check",
      sql`length(${table.slug}) BETWEEN 1 AND 64 AND ${table.slug} ~ '^[a-z0-9][a-z0-9-]*$'`,
    ),
    check(
      "agents_activation_check",
      sql`${table.activationRevision} >= -1 AND (${table.activeReleaseId} IS NULL) = (${table.activationRevision} = -1)`,
    ),
    check(
      "agents_description_check",
      sql`${table.description} IS NULL OR length(${table.description}) <= ${sql.raw(String(AGENT_DESCRIPTION_MAX_LENGTH))}`,
    ),
  ],
);

// An agent's admins: a member gains that agent's management actions. Whoever
// creates an agent is its first. A team as admin comes later.
export const agentAdmins = pgTable(
  "agent_admins",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    userId: uuid("user_id").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.userId] }),
    foreignKey({
      name: "agent_admins_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // An admin is a member of the agent's workspace, never someone else's.
    foreignKey({
      name: "agent_admins_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    index("agent_admins_user_idx").on(table.workspaceId, table.userId),
  ],
);

// What an agent's GitHub work may reach, read at every use and in no version:
// sessions with `github_policy_source = 'agent'` follow a change at once.
// `agents.github_enabled` stays the switch. No row: the agent's sessions run
// on their release.
export const agentGitHubSettings = pgTable(
  "agent_github_settings",
  {
    agentId: uuid("agent_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    repositories: jsonb().$type<string[]>().notNull(),
    pushApproval: boolean("push_approval").notNull(),
    features: jsonb().$type<GitHubFeatures>().notNull(),
    actionsAllow: jsonb("actions_allow").$type<unknown[]>().notNull(),
    // A session named no repository starts on this one.
    startRepositoryId: text("start_repository_id"),
    // `allow` | `ask` | `deny` for a push to an attached repository. Null on
    // a row saved before the column, which reads as `ask`; no column default,
    // because the save writes the value and a default would also rewrite what
    // those rows mean.
    pushAttached: text("push_attached"),
    revision: integer().notNull().default(1),
    /** No foreign key: the row outlives the account. */
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_github_settings_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "agent_github_settings_repositories_check",
      sql`jsonb_typeof(${table.repositories}) = 'array'`,
    ),
    check(
      "agent_github_settings_start_check",
      sql`${table.startRepositoryId} IS NULL OR ${table.repositories} ? ${table.startRepositoryId}`,
    ),
    check(
      "agent_github_settings_push_attached_check",
      sql`${table.pushAttached} IS NULL OR ${table.pushAttached} IN ('allow','ask','deny')`,
    ),
  ],
);

// A remote MCP server a workspace registered. `url` and `auth_kind` never change: delete and register again. The
// credential is the connection's, below, and its values are secrets.
export const workspaceMcpServers = pgTable(
  "workspace_mcp_servers",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    url: text().notNull(),
    authKind: text("auth_kind").$type<"oauth" | "bearer" | "none">().notNull(),
    /**
     * What the URL's name resolved to at registration: `public`, or
     * `private` once a manager acknowledged it, or carried over from the
     * operator's private allowlist. Null on a row from before: the egress
     * proxy's own lists then decide, as they did. Set once, like the URL.
     */
    network: text().$type<"public" | "private">(),
    oauth: jsonb().$type<WorkspaceMcpOAuthPin>(),
    tools: jsonb().$type<WorkspaceMcpTool[]>().notNull().default([]),
    /**
     * The list's tool whose hint sessions cannot read, from the last read;
     * null when they can. A key of this name inside `tools` entries, from a
     * release that kept it there, is never read.
     */
    toolsUnlistable:
      jsonb("tools_unlistable").$type<WorkspaceMcpUnlistableTool>(),
    toolsSkipped: integer("tools_skipped").notNull().default(0),
    /** The last read stopped short of a list a session can carry: none gets it. */
    toolsTooLarge: boolean("tools_too_large").notNull().default(false),
    toolsReadAt: timestamp("tools_read_at", { withTimezone: true }),
    /**
     * What a tool no admin chose for gets: `read_only` lets the tools the
     * server marks read-only, `allow_all` every one. A row from before the
     * column keeps `allow_all`, as its tools were; a server registered since
     * starts `read_only`.
     */
    toolDefault: text("tool_default")
      .$type<"allow_all" | "read_only">()
      .notNull()
      .default("read_only"),
    /** An admin's `allow` or `block` by tool name. */
    toolChoices: jsonb("tool_choices")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    /** The tools the server marked `readOnlyHint: true`. */
    toolsReadOnly: text("tools_read_only").array().notNull().default([]),
    /**
     * The `tools_read_at` the marks were read with. A release that keeps no
     * marks rewrites the list and not this, and the marks then count for
     * none: every tool is a write tool until the list is read again.
     */
    toolsHintsReadAt: timestamp("tools_hints_read_at", { withTimezone: true }),
    /** Whether an agent created from now on starts with the server on. */
    defaultInstall: boolean("default_install").notNull().default(true),
    /** No foreign key: the row outlives the account. */
    createdByUserId: uuid("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** A deleted server keeps its row with `oauth` cleared. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    uniqueIndex("workspace_mcp_servers_name_uniq")
      .on(table.workspaceId, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "workspace_mcp_servers_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    unique("workspace_mcp_servers_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    check(
      "workspace_mcp_servers_name_check",
      sql`${table.name} ~ '^[a-z0-9](?:[a-z0-9-]|_(?!_)){0,31}$' AND ${table.name} NOT IN (${sqlLiterals(MCP_RESERVED_SERVER_NAMES)})`,
    ),
    check(
      "workspace_mcp_servers_auth_kind_check",
      sql`${table.authKind} IN ('oauth', 'bearer', 'none')`,
    ),
    check(
      "workspace_mcp_servers_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
    check(
      "workspace_mcp_servers_oauth_check",
      sql`${table.deletedAt} IS NOT NULL OR (${table.authKind} = 'oauth') = (${table.oauth} IS NOT NULL)`,
    ),
    check(
      "workspace_mcp_servers_tools_check",
      sql`jsonb_typeof(${table.tools}) = 'array' AND ${table.toolsSkipped} >= 0`,
    ),
    check(
      "workspace_mcp_servers_tool_default_check",
      sql`${table.toolDefault} IN ('allow_all', 'read_only')`,
    ),
    check(
      "workspace_mcp_servers_tool_choices_check",
      sql`jsonb_typeof(${table.toolChoices}) = 'object'`,
    ),
  ],
);

// The workspace servers an agent admin left on for an agent, which is what a
// control-host from before default-on reads a row as. Nothing reads them to
// decide what an agent uses: that is every server of its workspace but those
// in agentWorkspaceMcpServersOff. `enabled` is no longer read or written
// false; off pairs written there moved out. Both keys carry the workspace, so
// a row cannot pair an agent with another workspace's server.
export const agentWorkspaceMcpServers = pgTable(
  "agent_workspace_mcp_servers",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /** No foreign key: the row outlives the account. */
    addedByUserId: uuid("added_by_user_id"),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    enabled: boolean().notNull().default(true),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.serverId] }),
    foreignKey({
      name: "agent_workspace_mcp_servers_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_workspace_mcp_servers_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_workspace_mcp_servers_server_idx").on(table.serverId),
  ],
);

// A workspace server an agent admin turned off for an agent. Kept apart from
// agentWorkspaceMcpServers, whose rows an older control-host takes for
// servers the agent has on: there an off pair would turn the server on.
export const agentWorkspaceMcpServersOff = pgTable(
  "agent_workspace_mcp_servers_off",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /**
     * No foreign key: the row outlives the account. Null when a migration,
     * an earlier control-host's save or the agent's creation turned it off.
     */
    turnedOffByUserId: uuid("turned_off_by_user_id"),
    turnedOffAt: timestamp("turned_off_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.serverId] }),
    foreignKey({
      name: "agent_workspace_mcp_servers_off_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_workspace_mcp_servers_off_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_workspace_mcp_servers_off_server_idx").on(table.serverId),
  ],
);

// The tools of one workspace server an agent admin blocked for an agent, a
// narrowing of the workspace's rules only. Apart from agentWorkspaceMcpServers,
// whose rows an earlier console's save deletes and writes again.
export const agentWorkspaceMcpServerTools = pgTable(
  "agent_workspace_mcp_server_tools",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /** Bare tool names, as the server lists them. */
    blocked: text().array().notNull().default([]),
    /** No foreign key: the row outlives the account. */
    changedByUserId: uuid("changed_by_user_id"),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.serverId] }),
    foreignKey({
      name: "agent_workspace_mcp_server_tools_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_workspace_mcp_server_tools_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_workspace_mcp_server_tools_server_idx").on(table.serverId),
  ],
);

// The credential a server's calls go with, one per subject: only the
// workspace's own for now. A sign-in in progress is the pending_* columns; its
// PKCE verifier and the tokens are secrets of owner
// `workspace_mcp:<server id>:<subject>`.
export const workspaceMcpConnections = pgTable(
  "workspace_mcp_connections",
  {
    serverId: uuid("server_id")
      .notNull()
      .references(() => workspaceMcpServers.id, { onDelete: "cascade" }),
    subject: text().notNull(),
    state: text()
      .$type<"none" | "active" | "needs_reauth">()
      .notNull()
      .default("none"),
    reauthReason: text("reauth_reason").$type<
      "invalid_grant" | "invalid_client" | "scope_widened" | "expired"
    >(),
    generation: integer().notNull().default(0),
    pendingFlowId: uuid("pending_flow_id"),
    pendingStateSha256: bytea("pending_state_sha256"),
    /** No foreign key: the row outlives the account. */
    pendingStartedByUserId: uuid("pending_started_by_user_id"),
    pendingExpiresAt: timestamp("pending_expires_at", { withTimezone: true }),
    connectedByUserId: uuid("connected_by_user_id"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    grantedScope: text("granted_scope"),
    refreshFailedAt: timestamp("refresh_failed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "workspace_mcp_connections_pk",
      columns: [table.serverId, table.subject],
    }),
    index("workspace_mcp_connections_connected_by_idx").on(
      table.connectedByUserId,
    ),
    check(
      "workspace_mcp_connections_subject_check",
      sql`${table.subject} = 'workspace'`,
    ),
    check(
      "workspace_mcp_connections_state_check",
      sql`${table.state} IN ('none', 'active', 'needs_reauth')`,
    ),
    check(
      "workspace_mcp_connections_reauth_check",
      sql`(${table.state} = 'needs_reauth') = (${table.reauthReason} IS NOT NULL) AND (${table.reauthReason} IS NULL OR ${table.reauthReason} IN ('invalid_grant', 'invalid_client', 'scope_widened', 'expired'))`,
    ),
    check(
      "workspace_mcp_connections_pending_check",
      sql`(${table.pendingFlowId} IS NULL) = (${table.pendingStateSha256} IS NULL) AND (${table.pendingFlowId} IS NULL) = (${table.pendingStartedByUserId} IS NULL) AND (${table.pendingFlowId} IS NULL) = (${table.pendingExpiresAt} IS NULL)`,
    ),
    check(
      "workspace_mcp_connections_connected_check",
      sql`${table.state} = 'none' OR ${table.connectedAt} IS NOT NULL`,
    ),
  ],
);

// contract: no code reads or writes this table since the release after
// v0.6.6, its last user. A later release drops it.
export const agentPullRequestSettings = pgTable(
  "agent_pull_request_settings",
  {
    agentId: uuid("agent_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    formatting: text().notNull(),
    template: text(),
    templateName: text("template_name"),
    revision: integer().notNull().default(1),
    /** No foreign key: the row outlives the account. */
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_pull_request_settings_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "agent_pull_request_settings_formatting_check",
      sql`${table.formatting} IN (${sqlLiterals(AGENT_PULL_REQUEST_FORMATTING_VALUES)})`,
    ),
  ],
);

// A group of people in a workspace.
export const memberTeams = pgTable(
  "member_teams",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    revision: integer().notNull().default(1),
    /**
     * Set only by migration 0243 on the team that took the agents which had
     * no managing team. Such agents keep the visibility they had: axis B does
     * not hide their workspace sessions, until an agent moves to a real team.
     */
    holdsUnassigned: boolean("holds_unassigned").notNull().default(false),
  },
  (table) => [
    unique("member_teams_workspace_id_key").on(table.workspaceId, table.id),
    uniqueIndex("member_teams_live_name_uniq")
      .on(table.workspaceId, table.name)
      .where(sql`${table.archivedAt} IS NULL`),
    check(
      "member_teams_name_check",
      sql`length(${table.name}) BETWEEN 1 AND 100`,
    ),
  ],
);

// Read at every decision: a removed row stops granting from the next request.
export const memberTeamMembers = pgTable(
  "member_team_members",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: uuid("team_id").notNull(),
    userId: uuid("user_id").notNull(),
    addedBy: uuid("added_by").references(() => users.id),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    role: text().notNull().default("member"),
  },
  (table) => [
    check(
      "member_team_members_role_check",
      sql`${table.role} IN (${sql.raw(sqlList(TEAM_MEMBER_ROLE_VALUES))})`,
    ),
    foreignKey({
      name: "member_team_members_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    // Only a member of the team's own workspace can join it.
    foreignKey({
      name: "member_team_members_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    uniqueIndex("member_team_members_live_uniq")
      .on(table.teamId, table.userId)
      .where(sql`${table.removedAt} IS NULL`),
    index("member_team_members_user_idx")
      .on(table.workspaceId, table.userId)
      .where(sql`${table.removedAt} IS NULL`),
  ],
);

// A team as an agent's admin: every live member of it administers the agent.
export const agentAdminTeams = pgTable(
  "agent_admin_teams",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    teamId: uuid("team_id").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.teamId] }),
    foreignKey({
      name: "agent_admin_teams_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "agent_admin_teams_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    index("agent_admin_teams_team_idx").on(table.teamId),
  ],
);

// Who may use an agent: one row per agent. `workspace` is every member,
// `private` the members of the teams in agent_usage_targets. Every agent has
// its row from creation (0265 backfilled the rest). `revision` is the If-Match
// of an edit and moves when the scope or the targets do; `limits_revision` is
// for the caller limits that read it.
export const agentUsage = pgTable(
  "agent_usage",
  {
    agentId: uuid("agent_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    scope: text().notNull().default("workspace"),
    revision: integer().notNull().default(1),
    limitsRevision: integer("limits_revision").notNull().default(1),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_usage_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // The key agent_usage_targets points at, so a target cannot name another
    // workspace than its agent's.
    unique("agent_usage_workspace_agent_uniq").on(
      table.workspaceId,
      table.agentId,
    ),
    check(
      "agent_usage_scope_check",
      sql`${table.scope} IN ('workspace','private')`,
    ),
    check("agent_usage_revision_check", sql`${table.revision} > 0`),
    check(
      "agent_usage_limits_revision_check",
      sql`${table.limitsRevision} > 0`,
    ),
  ],
);

// What a private agent lists: a team (the v1 API) or a person, never both. A
// team's archive deletes its rows; scope = private with no row left admits no
// one but the people who manage the agent.
export const agentUsageTargets = pgTable(
  "agent_usage_targets",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id"),
    teamId: uuid("team_id"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "agent_usage_targets_one_target_check",
      sql`(${table.userId} IS NULL) <> (${table.teamId} IS NULL)`,
    ),
    uniqueIndex("agent_usage_targets_team_uniq")
      .on(table.agentId, table.teamId)
      .where(sql`${table.teamId} IS NOT NULL`),
    uniqueIndex("agent_usage_targets_user_uniq")
      .on(table.agentId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    foreignKey({
      name: "agent_usage_targets_usage_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agentUsage.workspaceId, agentUsage.agentId],
    }),
    foreignKey({
      name: "agent_usage_targets_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    foreignKey({
      name: "agent_usage_targets_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    index("agent_usage_targets_team_idx").on(table.teamId),
  ],
);

// What a caller may do through an agent, one row per caller target: the
// workspace, a team, a Slack channel, or (stored, not taken by the v1 API) a
// person. `tools_deny` and `credentials_deny` list what is refused;
// `repositories` and `mcp_servers` list all that is allowed, NULL meaning no
// limit and an empty array none. Names are not checked against anything, and
// a repository id the catalog later drops stays here. A team's archive deletes
// its rows. The agent's `agent_usage.limits_revision` versions the whole set.
export const agentCallerLimits = pgTable(
  "agent_caller_limits",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    targetKind: text("target_kind")
      .$type<"workspace" | "team" | "channel" | "user">()
      .notNull(),
    teamId: uuid("team_id"),
    channelId: text("channel_id"),
    userId: uuid("user_id"),
    toolsDeny: text("tools_deny").array().notNull().default(sql`'{}'`),
    repositories: text().array(),
    mcpServers: text("mcp_servers").array(),
    credentialsDeny: text("credentials_deny")
      .array()
      .notNull()
      .default(sql`'{}'`),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Exactly the column of the kind is set (none for the workspace).
    check(
      "agent_caller_limits_target_check",
      sql`(${table.targetKind} = 'workspace' AND ${table.teamId} IS NULL AND ${table.channelId} IS NULL AND ${table.userId} IS NULL)
        OR (${table.targetKind} = 'team' AND ${table.teamId} IS NOT NULL AND ${table.channelId} IS NULL AND ${table.userId} IS NULL)
        OR (${table.targetKind} = 'channel' AND ${table.teamId} IS NULL AND ${table.channelId} IS NOT NULL AND ${table.userId} IS NULL)
        OR (${table.targetKind} = 'user' AND ${table.teamId} IS NULL AND ${table.channelId} IS NULL AND ${table.userId} IS NOT NULL)`,
    ),
    // One rule per target; NULLS NOT DISTINCT so the workspace's, whose
    // target columns are all NULL, cannot repeat either.
    unique("agent_caller_limits_target_uniq")
      .on(
        table.agentId,
        table.targetKind,
        table.teamId,
        table.channelId,
        table.userId,
      )
      .nullsNotDistinct(),
    foreignKey({
      name: "agent_caller_limits_usage_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agentUsage.workspaceId, agentUsage.agentId],
    }),
    foreignKey({
      name: "agent_caller_limits_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    foreignKey({
      name: "agent_caller_limits_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    index("agent_caller_limits_team_idx").on(table.teamId),
  ],
);

// Who sees a session. No row reads as `workspace`, which is what every
// session made before this table, and every web, API and channel session
// since, starts as.
export const sessionShares = pgTable(
  "session_shares",
  {
    sessionId: uuid("session_id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    scope: text().notNull(),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revision: integer().notNull().default(1),
  },
  (table) => [
    // NOT NULL workspace_id makes this pin the row to its session's
    // workspace; a legacy session has none and cannot be shared.
    foreignKey({
      name: "session_shares_session_fk",
      columns: [table.sessionId, table.ownerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }),
    unique("session_shares_workspace_session_key").on(
      table.workspaceId,
      table.sessionId,
    ),
    check(
      "session_shares_scope_check",
      sql`${table.scope} IN (${sqlLiterals(SESSION_SHARE_SCOPE_VALUES)})`,
    ),
  ],
);

// The people or teams a `people` or `team` share names; a team is read for
// its live members at every decision.
export const sessionShareTargets = pgTable(
  "session_share_targets",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    userId: uuid("user_id"),
    teamId: uuid("team_id"),
    addedBy: uuid("added_by").references(() => users.id),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "session_share_targets_share_fk",
      columns: [table.workspaceId, table.sessionId],
      foreignColumns: [sessionShares.workspaceId, sessionShares.sessionId],
    }).onDelete("cascade"),
    foreignKey({
      name: "session_share_targets_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    foreignKey({
      name: "session_share_targets_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    check(
      "session_share_targets_one_check",
      sql`(${table.userId} IS NULL) <> (${table.teamId} IS NULL)`,
    ),
    uniqueIndex("session_share_targets_user_uniq")
      .on(table.sessionId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    uniqueIndex("session_share_targets_team_uniq")
      .on(table.sessionId, table.teamId)
      .where(sql`${table.teamId} IS NOT NULL`),
  ],
);

// "This Slack app and bot is this agent". App and team are the install's; the
// bot user is pinned here, so a reinstall that answers as another bot resolves
// to no one until linked again.
export const agentIdentities = pgTable(
  "agent_identities",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    provider: text().$type<"slack_bot">().notNull(),
    installationId: uuid("installation_id").notNull(),
    /** The bot user id `auth.test` reported when the identity was linked. */
    externalPrincipalId: text("external_principal_id").notNull(),
    /** The bot token's name in the secret store; the value is never here. */
    credentialRef: text("credential_ref").notNull(),
    status: text().$type<"active" | "revoked">().notNull().default("active"),
    revision: integer().notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedBy: uuid("revoked_by").references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "agent_identities_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "agent_identities_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    // An event's app and team name one agent at most.
    uniqueIndex("agent_identities_installation_live_uniq")
      .on(table.installationId)
      .where(sql`${table.status} = 'active'`),
    index("agent_identities_agent_idx").on(table.agentId),
    check(
      "agent_identities_provider_check",
      sql`${table.provider} IN (${sql.raw(sqlList(AGENT_IDENTITY_PROVIDER_VALUES))})`,
    ),
    check(
      "agent_identities_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(AGENT_IDENTITY_STATUS_VALUES))})`,
    ),
    check(
      "agent_identities_revoked_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
    check(
      "agent_identities_credential_ref_check",
      sql`${table.credentialRef} ~ '^[a-z0-9][a-z0-9._:/-]{0,127}$'`,
    ),
  ],
);

// A workspace owner's or admin's approval of the Slack notice, at one version,
// for one agent's app as installed in one Slack team. It counts only while the
// agent's live install is in that team. Rows are never deleted: a revoke sets
// revoked_at, and a reinstall in another team leaves them unmatched.
export const slackNoticeApprovals = pgTable(
  "slack_notice_approvals",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    /** `SLACK_NOTICE_VERSIONS`; the notice's text is not stored. */
    noticeVersion: integer("notice_version").notNull(),
    /** No foreign key: the row outlives the account. */
    approvedBy: uuid("approved_by").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedBy: uuid("revoked_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "slack_notice_approvals_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    uniqueIndex("slack_notice_approvals_live_uniq")
      .on(table.agentId, table.slackTeamId, table.noticeVersion)
      .where(sql`${table.revokedAt} IS NULL`),
    check(
      "slack_notice_approvals_version_check",
      sql`${table.noticeVersion} >= 1`,
    ),
    check(
      "slack_notice_approvals_revoked_check",
      sql`(${table.revokedAt} IS NULL) = (${table.revokedBy} IS NULL)`,
    ),
  ],
);

// How an agent answers in one place of a chat surface: a Slack channel of its
// app's install, or that install's DMs, which share one row with no channel id.
// Rows are revoked, never deleted; a write replaces the row and bumps
// `revision`. The install is the agent's own: the store takes it from the
// agent's live identity.
export const surfaceBindings = pgTable(
  "surface_bindings",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    surface: text().$type<"web" | "slack" | "api">().notNull().default("slack"),
    installationId: uuid("installation_id"),
    externalSurfaceId: text("external_surface_id"),
    surfaceKind: text("surface_kind").$type<
      "public_channel" | "private_channel" | "dm"
    >(),
    mode: text().$type<"off" | "on">().notNull(),
    /** `BINDING_LISTEN_VALUES`: a new channel listens to every message. */
    listen: text()
      .$type<"free" | "mention" | "off">()
      .notNull()
      .default("free"),
    /** M1's judgments per hour in the channel (`m1JudgmentsPerHourSchema`). */
    m1JudgmentsPerHour: integer("m1_judgments_per_hour")
      .notNull()
      .default(M1_JUDGMENTS_PER_HOUR_DEFAULT),
    /** The channel's ceiling; `surfaceCeilingSchema` split in two columns. */
    ceilingActions: text("ceiling_actions").array().notNull(),
    ceilingDisclosure: text("ceiling_disclosure")
      .$type<"full" | "summary">()
      .notNull(),
    home: boolean().notNull().default(false),
    /**
     * How the channel's threads hear of their turns, unless a link says.
     * Null: none picked, so its agent's rollout says (`reportModeOf`).
     */
    reportMode: text("report_mode").$type<ReportModeChoice>(),
    memoryWritePolicy: text("memory_write_policy")
      .$type<"deny" | "allow_explicit">()
      .notNull()
      .default("deny"),
    status: text()
      .$type<
        | "ready"
        | "pending_approval"
        | "left"
        | "gone"
        | "partial"
        | "failed"
        | "revoked"
      >()
      .notNull()
      .default("ready"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /**
     * The newest join/leave of the channel (`slack_channel_lifecycle`, Slack's
     * own clock) the approval already knew of; 0 when there was none. A later
     * leave voids the approval, an earlier or equal one cannot. Null until
     * approved, and for an approval made before this column existed.
     */
    approvedLifecycleUs: bigint("approved_lifecycle_us", { mode: "number" }),
    muted: boolean().notNull().default(false),
    /** `surfaceMembershipSchema`; null until Slack was asked. */
    membership: text().$type<SurfaceMembershipState>(),
    membershipError: text("membership_error"),
    /**
     * Whether Slack last said another organization shares the channel (Slack
     * Connect), as of `externalSharedAt`. Observed, not set: no revision, no
     * receipt. While true, no post of the channel is held, whatever `listen`
     * says.
     */
    externalShared: boolean("external_shared").notNull().default(false),
    externalSharedAt: timestamp("external_shared_at", { withTimezone: true }),
    /** A stop over the channel, `mode` off: when, by whom, why; until on. */
    emergencyStoppedAt: timestamp("emergency_stopped_at", {
      withTimezone: true,
    }),
    emergencyStoppedBy: uuid("emergency_stopped_by").references(() => users.id),
    emergencyStopReason: text("emergency_stop_reason"),
    /** `mode` as the stop found it; a member's turn-on goes back only to on. */
    emergencyStopPriorMode: text("emergency_stop_prior_mode"),
    revision: integer().notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "surface_bindings_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "surface_bindings_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    // One live binding per channel of an install, and one DM row.
    uniqueIndex("surface_bindings_channel_live_uniq")
      .on(table.installationId, table.externalSurfaceId)
      .where(sql`${table.revokedAt} IS NULL`),
    uniqueIndex("surface_bindings_dm_live_uniq")
      .on(table.installationId)
      .where(sql`${table.surfaceKind} = 'dm' AND ${table.revokedAt} IS NULL`),
    uniqueIndex("surface_bindings_home_live_uniq")
      .on(table.agentId)
      .where(sql`${table.home} AND ${table.revokedAt} IS NULL`),
    index("surface_bindings_agent_idx").on(table.agentId),
    // A stopped channel is off, its stop says when and why, and the mode it
    // found is one a channel has (null on a row stopped before it was kept).
    check(
      "surface_bindings_emergency_stop_check",
      sql`(${table.emergencyStoppedAt} IS NULL) = (${table.emergencyStopReason} IS NULL) AND (${table.emergencyStoppedAt} IS NULL OR ${table.mode} = 'off') AND (${table.emergencyStopPriorMode} IS NULL OR ${table.emergencyStopPriorMode} IN ('off', 'on'))`,
    ),
    check(
      "surface_bindings_surface_check",
      sql`${table.surface} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
    check(
      "surface_bindings_surface_kind_check",
      sql`${table.surfaceKind} IN (${sql.raw(sqlList(SURFACE_CHANNEL_KIND_VALUES))})`,
    ),
    check(
      "surface_bindings_mode_check",
      sql`${table.mode} IN (${sql.raw(sqlList(BINDING_MODE_VALUES))})`,
    ),
    check(
      "surface_bindings_listen_check",
      sql`${table.listen} IN (${sql.raw(sqlList(BINDING_LISTEN_VALUES))})`,
    ),
    // `none` is a moved link's value only: no channel picks it.
    check(
      "surface_bindings_report_mode_check",
      sql`${table.reportMode} IN (${sql.raw(sqlList(REPORT_MODE_CHOICES))})`,
    ),
    check(
      "surface_bindings_ceiling_check",
      sql`${table.ceilingActions} <@ ${textArrayLiteral(SLACK_SURFACE_ACTION_VALUES)} AND ${table.ceilingDisclosure} IN (${sql.raw(sqlList(SURFACE_DISCLOSURE_VALUES))})`,
    ),
    check(
      "surface_bindings_memory_write_policy_check",
      sql`${table.memoryWritePolicy} IN (${sql.raw(sqlList(MEMORY_WRITE_POLICY_VALUES))})`,
    ),
    check(
      "surface_bindings_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(SURFACE_BINDING_STATUS_VALUES))})`,
    ),
    check(
      "surface_bindings_membership_check",
      sql`(${table.membership} IS NULL OR ${table.membership} IN (${sql.raw(sqlList(SURFACE_MEMBERSHIP_STATE_VALUES))})) AND (${table.membershipError} IS NULL OR ${table.membership} IS NOT NULL)`,
    ),
    check(
      "surface_bindings_revoked_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
    // The DM row covers every DM, so it names no channel; a DM is never home.
    check(
      "surface_bindings_dm_check",
      sql`${table.surfaceKind} IS DISTINCT FROM 'dm' OR (${table.externalSurfaceId} IS NULL AND NOT ${table.home})`,
    ),
    // `ready` claims routing works: a slack row then has what routing reads.
    check(
      "surface_bindings_ready_check",
      sql`${table.surface} <> 'slack' OR ${table.status} <> 'ready' OR (${table.installationId} IS NOT NULL AND ${table.surfaceKind} IS NOT NULL AND (${table.externalSurfaceId} IS NOT NULL OR ${table.surfaceKind} = 'dm'))`,
    ),
    check(
      "surface_bindings_pending_check",
      sql`${table.status} <> 'pending_approval' OR (${table.surface} = 'slack' AND ${table.installationId} IS NOT NULL AND ${table.externalSurfaceId} IS NOT NULL AND ${table.surfaceKind} = 'private_channel' AND NOT ${table.home})`,
    ),
    // A channel Slack deleted is inactive and holds no approval or home; it
    // keeps its kind, which a join that brings it back reads.
    check(
      "surface_bindings_gone_check",
      sql`${table.status} <> 'gone' OR (${table.surface} = 'slack' AND ${table.installationId} IS NOT NULL AND ${table.externalSurfaceId} IS NOT NULL AND COALESCE(${table.surfaceKind} IN ('public_channel', 'private_channel'), false) AND NOT ${table.home} AND ${table.approvedAt} IS NULL AND ${table.approvedLifecycleUs} IS NULL)`,
    ),
    // A channel the bot left is inactive and holds no approval; COALESCE keeps
    // a NULL kind from passing the check as an unknown.
    check(
      "surface_bindings_left_check",
      sql`${table.status} <> 'left' OR (${table.surface} = 'slack' AND ${table.installationId} IS NOT NULL AND ${table.externalSurfaceId} IS NOT NULL AND COALESCE(${table.surfaceKind} = 'private_channel', false) AND NOT ${table.home} AND ${table.approvedAt} IS NULL AND ${table.approvedLifecycleUs} IS NULL)`,
    ),
    check("surface_bindings_revision_check", sql`${table.revision} >= 1`),
    check(
      "surface_bindings_m1_judgments_per_hour_check",
      sql`${table.m1JudgmentsPerHour} BETWEEN 1 AND ${sql.raw(String(M1_JUDGMENTS_PER_HOUR_MAX))}`,
    ),
  ],
);

/**
 * The newest join/leave Slack told us of per channel of an install, as
 * microseconds since the epoch (Slack's `event_ts` has no finer unit, and a
 * millisecond would tie two events). Kept apart from `surface_bindings` so
 * it outlives a revoked binding: those events carry no `ts`, so an old one
 * arriving late is told apart by this.
 */
export const slackChannelLifecycle = pgTable(
  "slack_channel_lifecycle",
  {
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    lastEventUs: bigint("last_event_us", { mode: "number" }).notNull(),
    /** The newest join and leave seen, whether or not Slack answered after. */
    lastJoinUs: bigint("last_join_us", { mode: "number" }),
    lastLeaveUs: bigint("last_leave_us", { mode: "number" }),
  },
  (table) => [
    primaryKey({
      name: "slack_channel_lifecycle_pk",
      columns: [table.installationId, table.channelId],
    }),
    foreignKey({
      name: "slack_channel_lifecycle_installation_fk",
      columns: [table.installationId],
      foreignColumns: [slackInstallations.id],
    }),
  ],
);

/**
 * Temporary cache for the channel member check, kept 5 minutes
 * (`SLACK_MEMBER_CACHE_TTL_MS`): the Slack user ids `conversations.members`
 * answered and when, nothing a member wrote. A member event voids the list
 * (`invalidated_at`), and a read that began before that cannot write it back.
 */
export const slackChannelMemberCache = pgTable(
  "slack_channel_member_cache",
  {
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    memberIds: text("member_ids").array().notNull().default(sql`'{}'`),
    /** When the read that wrote `member_ids` ended; null after a void alone. */
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "slack_channel_member_cache_pk",
      columns: [table.installationId, table.channelId],
    }),
    foreignKey({
      name: "slack_channel_member_cache_installation_fk",
      columns: [table.installationId],
      foreignColumns: [slackInstallations.id],
    }).onDelete("cascade"),
    check(
      "slack_channel_member_cache_time_check",
      sql`${table.fetchedAt} IS NOT NULL OR ${table.invalidatedAt} IS NOT NULL`,
    ),
  ],
);

// The conversation layer's scope objects. A channel holds one context every
// agent in it shares; an agent holds one main conversation per channel and
// one per person it talks to in DMs. Keys are these columns and their
// uniques; `channel:{W}:{T}:{C}`-style scope keys are derived, never stored.
// A conversation is found or made on its first input, not when the bot joins.
export const channelContexts = pgTable(
  "channel_contexts",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Slack team id. */
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("channel_contexts_channel_uniq").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
    ),
    // Scope keys join these with ":"; contracts SLACK_SCOPE_SEGMENT_PATTERN.
    check(
      "channel_contexts_ids_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    kind: text().$type<ConversationKind>().notNull(),
    teamId: text("team_id"),
    channelId: text("channel_id"),
    /** A Werft user, not a Slack one. A DM's D… channel is not kept here. */
    personUserId: uuid("person_user_id"),
    /** `CONVERSATION_CHANNEL_STATE_VALUES`: archived or deleted, as Slack said. */
    channelState: text("channel_state")
      .$type<ConversationChannelState>()
      .notNull()
      .default("active"),
    /** The newest Slack time (µs) of the archive, unarchive or delete applied. */
    channelStateUs: bigint("channel_state_us", { mode: "number" }),
    /** The name of the last rename seen; null until a channel is renamed. */
    channelName: text("channel_name"),
    channelNameUs: bigint("channel_name_us", { mode: "number" }),
    /** The last admin delete of the conversation's records: when, and who. */
    recordsDeletedAt: timestamp("records_deleted_at", { withTimezone: true }),
    recordsDeletedByUserId: uuid("records_deleted_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversations_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // Null in a DM row, so it holds for channel rows only.
    foreignKey({
      name: "conversations_channel_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelContexts.workspaceId,
        channelContexts.teamId,
        channelContexts.channelId,
      ],
    }),
    foreignKey({
      name: "conversations_person_fk",
      columns: [table.workspaceId, table.personUserId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    foreignKey({
      name: "conversations_records_deleted_by_fk",
      columns: [table.workspaceId, table.recordsDeletedByUserId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }),
    check(
      "conversations_records_deleted_check",
      sql`(${table.recordsDeletedAt} IS NULL) = (${table.recordsDeletedByUserId} IS NULL)`,
    ),
    // Nulls are distinct, so each unique holds only for its own kind.
    unique("conversations_channel_uniq").on(
      table.agentId,
      table.teamId,
      table.channelId,
    ),
    unique("conversations_dm_uniq").on(table.agentId, table.personUserId),
    // What conversation_topics references: its agent and kind, and for a
    // channel conversation its channel.
    unique("conversations_agent_kind_key").on(
      table.workspaceId,
      table.agentId,
      table.id,
      table.kind,
    ),
    unique("conversations_channel_key").on(
      table.id,
      table.teamId,
      table.channelId,
    ),
    check(
      "conversations_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(CONVERSATION_KIND_VALUES))})`,
    ),
    check(
      "conversations_channel_state_check",
      sql`${table.channelState} IN (${sql.raw(sqlList(CONVERSATION_CHANNEL_STATE_VALUES))}) AND (${table.kind} = 'channel' OR (${table.channelState} = 'active' AND ${table.channelStateUs} IS NULL AND ${table.channelName} IS NULL AND ${table.channelNameUs} IS NULL))`,
    ),
    check(
      "conversations_channel_name_check",
      sql`${table.channelName} IS NULL OR char_length(${table.channelName}) BETWEEN 1 AND ${sql.raw(String(SLACK_CHANNEL_NAME_MAX))}`,
    ),
    // A row is a channel's or a person's, never both.
    check(
      "conversations_place_check",
      sql`(${table.kind} = 'channel' AND ${table.teamId} IS NOT NULL AND ${table.channelId} IS NOT NULL AND ${table.personUserId} IS NULL) OR (${table.kind} = 'dm' AND ${table.personUserId} IS NOT NULL AND ${table.teamId} IS NULL AND ${table.channelId} IS NULL)`,
    ),
  ],
);

// One top-level message and its thread is one topic. The id is the server's;
// the Slack thread is its alias, empty for a web topic until Slack places it.
// A channel topic's alias is in its conversation's channel; a DM topic's
// names the D… channel as Slack sent it.
export const conversationTopics = pgTable(
  "conversation_topics",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    /** The conversation's, held to it by the FK below. */
    conversationKind: text("conversation_kind")
      .$type<ConversationKind>()
      .notNull(),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackThreadTs: text("slack_thread_ts"),
    // The alias's channel when the conversation is a channel's, else null:
    // the FK they feed holds a channel topic to its conversation's channel
    // and skips DM and web topics, as a FK skips a row with a null.
    channelTeamId: text("channel_team_id").generatedAlwaysAs(
      sql`CASE WHEN "conversation_kind" = 'channel' THEN "slack_team_id" END`,
    ),
    channelChannelId: text("channel_channel_id").generatedAlwaysAs(
      sql`CASE WHEN "conversation_kind" = 'channel' THEN "slack_channel_id" END`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversation_topics_conversation_fk",
      columns: [
        table.workspaceId,
        table.agentId,
        table.conversationId,
        table.conversationKind,
      ],
      foreignColumns: [
        conversations.workspaceId,
        conversations.agentId,
        conversations.id,
        conversations.kind,
      ],
    }),
    foreignKey({
      name: "conversation_topics_channel_fk",
      columns: [
        table.conversationId,
        table.channelTeamId,
        table.channelChannelId,
      ],
      foreignColumns: [
        conversations.id,
        conversations.teamId,
        conversations.channelId,
      ],
    }),
    // Unique per agent, as an input alias is: two agents in one thread each
    // have a topic of their own.
    unique("conversation_topics_slack_uniq").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.slackThreadTs,
    ),
    index("conversation_topics_conversation_idx").on(table.conversationId),
    // A NULL operand makes "~" NULL, which a CHECK passes; hence IS NOT NULL.
    check(
      "conversation_topics_slack_check",
      sql`(${table.slackTeamId} IS NULL AND ${table.slackChannelId} IS NULL AND ${table.slackThreadTs} IS NULL) OR (${table.slackTeamId} IS NOT NULL AND ${table.slackChannelId} IS NOT NULL AND ${table.slackThreadTs} IS NOT NULL AND ${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackThreadTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$')`,
    ),
  ],
);

/**
 * One conversation turn: of a topic, for one requester, ending in at most one
 * decision. Holds no Slack message text; what it read is in `sources`, its
 * input by its input row's pointer (a web input's) or a direct source. A web
 * input's row holds that input's text, which no other row does. Its calls
 * (`conversation_calls`) and engagements point at it.
 */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    id: uuid().$type<ConversationTurnId>().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").$type<ConversationId>().notNull(),
    // A topic with a turn is not dropped as empty.
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    origin: text().$type<ConversationTurnOrigin>().notNull(),
    state: text().$type<ConversationTurnState>().notNull(),
    // As on conversation_inputs: the server's value, never one read off text.
    requesterKind: text("requester_kind").notNull(),
    requesterId: text("requester_id").notNull(),
    inputText: text("input_text"),
    decision: text().$type<ConversationTurnDecision>(),
    decisionReason: text("decision_reason"),
    answerText: text("answer_text"),
    // Slack places and input ids (`StoredSourceSet`), never text.
    sources: jsonb().$type<StoredSourceSet>(),
    // A spawn_task decision's goal, end and repository: the model's reading
    // of the request, never the request; set with that decision alone.
    taskDraft: jsonb("task_draft").$type<ConversationTaskDraft>(),
    // A mention turn's Slack decision subject as its message was judged,
    // which its new task is judged on again.
    slackSubject:
      jsonb("slack_subject").$type<ConversationTurnSurfaceSubject>(),
    // What became of a spawn_task decision's task, or of a route_to_task
    // decision's hand-off, once its effect ran.
    taskEffect: text("task_effect").$type<
      ConversationTaskEffect | ConversationRouteEffect
    >(),
    // The open task a route_to_task decision named, as its tool checked it;
    // set with that decision alone, and checked again by its effect.
    routedSessionId: uuid("routed_session_id"),
    releaseId: text("release_id"),
    // The Slack installation the turn's messages came from, for the delete
    // that follows an app's removal; null for a web input's.
    slackInstallationId: uuid("slack_installation_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // The limit that ended a turn without a decision, and who held it there.
    limitReached: text("limit_reached").$type<ConversationTurnLimit>(),
    limitReachedBy: text("limit_reached_by").$type<ConversationTurnLimitSide>(),
    endReason: text("end_reason").$type<ConversationTurnEndReason>(),
    endDetail: text("end_detail"),
    // A mention's turn: when its Slack thread was set back from
    // "processing", or found a newer turn there that holds it.
    slackStatusResetAt: timestamp("slack_status_reset_at", {
      withTimezone: true,
    }),
    // Who holds the turn's thread status: its writer from the write until
    // it is queued, then a Slack role pass setting it back. One that died
    // holding it is passed over once the claim runs out.
    slackStatusClaimedAt: timestamp("slack_status_claimed_at", {
      withTimezone: true,
    }),
    // When the turn-ending pass queued this unqueued web try again, once.
    requeuedAt: timestamp("requeued_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "conversation_turns_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // Of the same agent and workspace, which every write of a turn checks.
    foreignKey({
      name: "conversation_turns_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "conversation_turns_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    foreignKey({
      name: "conversation_turns_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "conversation_turns_slack_installation_fk",
      columns: [table.slackInstallationId],
      foreignColumns: [slackInstallations.id],
    }),
    index("conversation_turns_conversation_idx").on(table.conversationId),
    // The agent's turn list, read backwards in its order, so a page reads
    // its own rows alone.
    index("conversation_turns_agent_page_idx")
      .on(table.agentId, table.createdAt, table.id)
      .where(sql`${table.origin} = 'm2'`),
    index("conversation_turns_topic_idx")
      .on(table.topicId)
      .where(sql`${table.topicId} IS NOT NULL`),
    // The Slack role's walk of the turns whose thread status is still due.
    index("conversation_turns_slack_status_due_idx")
      .on(table.createdAt)
      .where(
        sql`${table.slackStatusResetAt} IS NULL AND ${table.slackInstallationId} IS NOT NULL AND ${table.origin} = 'm2'`,
      ),
    // The same walk of a web input's turns, not ended yet: these alone.
    index("conversation_turns_web_status_due_idx")
      .on(table.createdAt)
      .where(
        sql`${table.slackStatusResetAt} IS NULL AND ${table.slackInstallationId} IS NULL AND ${table.origin} = 'm2' AND ${table.requesterKind} = 'user'`,
      ),
    // Which turns a delete mark's place is in, as on turns.
    index("conversation_turns_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    // The home timeline's window over a workspace's replies.
    index("conversation_turns_workspace_reply_idx")
      .on(table.workspaceId, table.endedAt)
      .where(sql`${table.decision} = 'reply'`),
    check(
      "conversation_turns_origin_check",
      sql`${table.origin} IN (${sql.raw(sqlList(CONVERSATION_TURN_ORIGIN_VALUES))})`,
    ),
    check(
      "conversation_turns_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(CONVERSATION_TURN_STATE_VALUES))})`,
    ),
    check(
      "conversation_turns_decision_check",
      sql`${table.decision} IN (${sql.raw(sqlList(CONVERSATION_TURN_DECISION_VALUES))})`,
    ),
    check(
      "conversation_turns_limit_check",
      sql`(${table.limitReached} IS NULL) = (${table.limitReachedBy} IS NULL) AND (${table.limitReached} IS NULL OR (${table.state} = 'no_decision' AND ${table.limitReached} IN (${sql.raw(sqlList(CONVERSATION_TURN_LIMIT_VALUES))}) AND ${table.limitReachedBy} IN (${sql.raw(sqlList(CONVERSATION_TURN_LIMIT_SIDE_VALUES))})))`,
    ),
    check(
      "conversation_turns_end_reason_check",
      sql`(${table.endReason} IS NULL OR (${table.state} = 'no_decision' AND ${table.endReason} IN (${sql.raw(sqlList(CONVERSATION_TURN_END_REASON_VALUES))}))) AND (${table.endDetail} IS NULL OR (${table.endReason} IS NOT NULL AND ${table.endDetail} ~ '^[a-z0-9_]{1,64}$'))`,
    ),
    // A web input's row is its text and nothing else; a runtime's turn has
    // no input text, a decision once decided, an answer only with one, and
    // an end once ended.
    check(
      "conversation_turns_shape_check",
      sql`CASE ${table.origin}
        WHEN 'web_input' THEN ${table.state} = 'received' AND ${table.inputText} IS NOT NULL AND ${table.requesterKind} = 'user' AND ${table.decision} IS NULL AND ${table.decisionReason} IS NULL AND ${table.answerText} IS NULL AND ${table.endedAt} IS NULL
        ELSE ${table.state} <> 'received' AND ${table.inputText} IS NULL
          AND (${table.decision} IS NOT NULL) = (${table.state} = 'decided')
          AND (${table.decisionReason} IS NULL OR ${table.decision} IS NOT NULL)
          AND (${table.answerText} IS NULL OR ${table.decision} IS NOT NULL)
          AND (${table.endedAt} IS NULL) = (${table.state} = 'running')
      END`,
    ),
    check(
      "conversation_turns_task_check",
      sql`(${table.taskDraft} IS NULL OR ${table.decision} IS NOT DISTINCT FROM 'spawn_task') AND (${table.routedSessionId} IS NULL OR ${table.decision} IS NOT DISTINCT FROM 'route_to_task') AND (${table.taskEffect} IS NULL OR (${table.decision} IS NOT DISTINCT FROM 'spawn_task' AND ${table.taskEffect} IN (${sql.raw(sqlList(CONVERSATION_TASK_EFFECT_VALUES))})) OR (${table.decision} IS NOT DISTINCT FROM 'route_to_task' AND ${table.taskEffect} IN (${sql.raw(sqlList(CONVERSATION_ROUTE_EFFECT_VALUES))}) AND (${table.taskEffect} <> 'routed' OR ${table.routedSessionId} IS NOT NULL)))`,
    ),
    check(
      "conversation_turns_text_check",
      sql`(${table.decisionReason} IS NULL OR char_length(${table.decisionReason}) BETWEEN 1 AND ${sql.raw(String(CONVERSATION_TURN_REASON_MAX))}) AND (${table.answerText} IS NULL OR char_length(${table.answerText}) <= ${sql.raw(String(CONVERSATION_TURN_TEXT_MAX))})`,
    ),
  ],
);

/**
 * A Slack thread of mention turns whose status is to be set again from what
 * its turns say: "processing" while one of them is still due, `active`
 * otherwise. Left when a newer turn's "processing" may have been overtaken by
 * an older one's `active`, and by a delete of the conversation's records,
 * which takes the turns away; it names the thread itself, so it outlives
 * them. Gone once Slack took the status it read; `rev` counts each time it
 * was left again, so a send read before that leaves it for the next pass.
 */
export const mentionThreadStatuses = pgTable(
  "mention_thread_statuses",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackInstallationId: uuid("slack_installation_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    rev: integer().notNull().default(1),
    // The pass sending it; one that died holding it is passed over once the
    // claim runs out.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "mention_thread_statuses_pkey",
      columns: [table.agentId, table.teamId, table.channelId, table.threadTs],
    }),
    foreignKey({
      name: "mention_thread_statuses_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mention_thread_statuses_slack_installation_fk",
      columns: [table.slackInstallationId],
      foreignColumns: [slackInstallations.id],
    }).onDelete("cascade"),
  ],
);

/**
 * A running conversation turn's permit: the token its runtime sends with
 * every provider request, and what each request may use. It reserves
 * nothing itself; each request the proxy is granted on it is a call of its
 * own in conversation_calls, reserved on the account its root chooses.
 * Holds no secret, only the token's hash.
 */
export const conversationTurnPermits = pgTable(
  "conversation_turn_permits",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().primaryKey(),
    tokenHash: bytea("token_hash").notNull(),
    // The turn's root, as its calls are charged: the person when there is
    // one (a personal key's maker for a key), its agent's team otherwise.
    rootKind: text("root_kind").$type<BudgetRootKind>().notNull(),
    requesterUserId: uuid("requester_user_id"),
    // What each call may use.
    connectionId: text("connection_id").notNull(),
    path: text().notNull(),
    model: text().notNull(),
    maxTokens: integer("max_tokens").notNull(),
    maxRequestBytes: integer("max_request_bytes").notNull(),
    // Every call's key; its attempt is the call's number in the turn.
    callKey: text("call_key").$type<ConversationCallKey>().notNull(),
    calls: integer().notNull().default(0),
    // Read tool calls (the refused one too), thread reads (a 429 sets them to
    // the limit) and the names of the tools it used; null on an older permit.
    toolCalls: integer("tool_calls").notNull().default(0),
    threadReads: integer("thread_reads").notNull().default(0),
    readTools: text("read_tools").array().default(sql`'{}'::text[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // The last call it was refused, and why: what the turn ended on.
    refusal: text().$type<ConversationTurnCallRefusal>(),
    // Beside a budget refusal, what refused it. An older image leaves it
    // null, and a refusal of another kind clears it: null reads as budget.
    refusedBy: text("refused_by").$type<ConversationCallRefusedBy>(),
    // Beside a refusal of the account's limit, whether the month's tokens of
    // unknown price refused it too. An older image leaves it null: not too.
    unknownPriceToo: boolean("unknown_price_too"),
    // Left waiting in its provider's line or on a 429: ended so, it was no try.
    waitedOnProvider: boolean("waited_on_provider").notNull().default(false),
    // A call of it was larger than all its provider gives: it ends on that.
    callTooLarge: boolean("call_too_large").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("conversation_turn_permits_token_uniq").on(table.tokenHash),
    foreignKey({
      name: "conversation_turn_permits_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    check(
      "conversation_turn_permits_root_kind_check",
      sql`${table.rootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "conversation_turn_permits_limits_check",
      sql`${table.maxTokens} >= 1 AND ${table.maxRequestBytes} >= 1 AND ${table.calls} >= 0 AND ${table.callKey} ~ '^[A-Za-z0-9_-]{1,128}:m2$'`,
    ),
    check(
      "conversation_turn_permits_tool_counts_check",
      sql`${table.toolCalls} >= 0 AND ${table.threadReads} >= 0`,
    ),
    check(
      "conversation_turn_permits_refusal_check",
      sql`${table.refusal} IN (${sql.raw(sqlList(CONVERSATION_TURN_CALL_REFUSAL_VALUES))})`,
    ),
    check(
      "conversation_turn_permits_refused_by_check",
      sql`${table.refusedBy} IN (${sql.raw(sqlList(CONVERSATION_CALL_REFUSED_BY_VALUES))})`,
    ),
  ],
);

/**
 * The task sessions a conversation turn opened, so a session's cost can be
 * read with the cost of the turn that opened it. Written with the turn's
 * `opened` effect, in its transaction. A session is opened by one turn at
 * most; a turn may open more. Goes with either side: a purged session or a
 * deleted turn leaves nothing to tie.
 */
export const conversationTurnSessions = pgTable(
  "conversation_turn_sessions",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().notNull(),
    sessionId: uuid("session_id").$type<SessionId>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.turnId, table.sessionId] }),
    uniqueIndex("conversation_turn_sessions_session_uniq").on(table.sessionId),
    foreignKey({
      name: "conversation_turn_sessions_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_turn_sessions_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
  ],
);

/**
 * What the conversation runtime last said asking any API process for a turn:
 * one row (id always true), overwritten as its id changes with each start.
 */
export const conversationRuntimeReports = pgTable(
  "conversation_runtime_reports",
  {
    id: boolean().primaryKey().default(true),
    /** Null when the runtime is older than saying it. */
    turnsAtOnce: integer("turns_at_once"),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("conversation_runtime_reports_single_row_check", sql`${table.id}`),
    check(
      "conversation_runtime_reports_turns_at_once_check",
      sql`${table.turnsAtOnce} >= 1`,
    ),
  ],
);

/**
 * The conversation turns waiting for a runtime and held by one, for every API
 * process alike. A row is one attempt at one input: `queued` until a runtime
 * leases it, `leased` until its report or its lease's end, then `ended`,
 * never handed out again. While queued it holds the turn sealed (its permit
 * token and its context), under a key derived for this use alone; the lease
 * clears it. Ten minutes after its end a row is `forgotten`: how it ended
 * is dropped, and the row stays so that input's attempt is not queued
 * again, with its lease's end for a turn queued behind it. The input id is the turn's own and need not be a
 * conversation_inputs row: an operator's input is in none.
 */
export const conversationTurnQueue = pgTable(
  "conversation_turn_queue",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>().primaryKey(),
    inputId: uuid("input_id").$type<ConversationInputId>().notNull(),
    attempt: integer().notNull(),
    topicId: uuid("topic_id").$type<ConversationTopicId>().notNull(),
    // The order turns were queued in, oldest first.
    seq: bigserial({ mode: "number" }).notNull(),
    state: text()
      .$type<"queued" | "leased" | "ended" | "forgotten">()
      .notNull(),
    takeBy: timestamp("take_by", { withTimezone: true }).notNull(),
    // How long it may wait from its topic's last turn's end.
    takeMs: integer("take_ms").notNull(),
    usableUntil: timestamp("usable_until", { withTimezone: true }),
    // Who waits on the turn and who it is for, read where a turn is picked
    // without opening it; null on a row queued before they were kept.
    priorityClass:
      text("priority_class").$type<ConversationTurnPriorityClass>(),
    requesterKind:
      text("requester_kind").$type<ConversationTurnRequesterKind>(),
    requesterId: text("requester_id"),
    turnNonce: bytea("turn_nonce"),
    turnCiphertext: bytea("turn_ciphertext"),
    // A turn that decided a task with no effect yet, or a Slack try with no
    // decision, keeps its sealed input, and only that, until the effect
    // settles, the next try takes it or its retries are given up, or this
    // passes.
    inputKeptUntil: timestamp("input_kept_until", { withTimezone: true }),
    leaseId: uuid("lease_id"),
    runtimeId: uuid("runtime_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    // How it ended: the holder's result, or not_taken / lease_expired.
    outcome: jsonb(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversation_turn_queue_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    unique("conversation_turn_queue_attempt_uniq").on(
      table.inputId,
      table.attempt,
    ),
    // The rows a lease looks at.
    index("conversation_turn_queue_open_idx")
      .on(table.seq)
      .where(sql`${table.state} IN ('queued', 'leased')`),
    // When each topic's last turn out ended.
    index("conversation_turn_queue_topic_idx").on(table.topicId, table.endedAt),
    // The ended turns a sweep forgets: the few not forgotten yet.
    index("conversation_turn_queue_ended_idx")
      .on(table.endedAt)
      .where(sql`${table.state} = 'ended'`),
    // The kept requests a sweep lets go at their deadline: the few kept now.
    index("conversation_turn_queue_kept_idx")
      .on(table.inputKeptUntil)
      .where(sql`${table.inputKeptUntil} IS NOT NULL`),
    check(
      "conversation_turn_queue_state_check",
      sql`${table.attempt} >= 1 AND ${table.takeMs} >= 0 AND CASE ${table.state}
        WHEN 'queued' THEN ${table.turnNonce} IS NOT NULL AND ${table.turnCiphertext} IS NOT NULL AND ${table.leaseId} IS NULL AND ${table.runtimeId} IS NULL AND ${table.leaseExpiresAt} IS NULL AND ${table.outcome} IS NULL AND ${table.endedAt} IS NULL
        WHEN 'leased' THEN (${table.turnNonce} IS NULL) = (${table.turnCiphertext} IS NULL) AND (${table.turnNonce} IS NULL OR ${table.inputKeptUntil} IS NOT NULL) AND ${table.leaseId} IS NOT NULL AND ${table.runtimeId} IS NOT NULL AND ${table.leaseExpiresAt} IS NOT NULL AND ${table.outcome} IS NULL AND ${table.endedAt} IS NULL
        WHEN 'ended' THEN (${table.turnNonce} IS NULL) = (${table.turnCiphertext} IS NULL) AND (${table.turnNonce} IS NULL OR ${table.inputKeptUntil} IS NOT NULL) AND (${table.leaseId} IS NULL) = (${table.runtimeId} IS NULL) AND (${table.leaseId} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND ${table.outcome} IS NOT NULL AND ${table.endedAt} IS NOT NULL
        WHEN 'forgotten' THEN (${table.turnNonce} IS NULL) = (${table.turnCiphertext} IS NULL) AND (${table.turnNonce} IS NULL OR ${table.inputKeptUntil} IS NOT NULL) AND (${table.leaseId} IS NULL) = (${table.runtimeId} IS NULL) AND (${table.leaseId} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND ${table.outcome} IS NULL AND ${table.endedAt} IS NOT NULL
        ELSE false
      END`,
    ),
    check(
      "conversation_turn_queue_priority_check",
      sql`(${table.priorityClass} IS NULL) = (${table.requesterKind} IS NULL) AND (${table.requesterKind} IS NULL) = (${table.requesterId} IS NULL) AND (${table.priorityClass} IS NULL OR ${table.priorityClass} IN (${sql.raw(sqlList(CONVERSATION_TURN_PRIORITY_CLASS_VALUES))}))`,
    ),
  ],
);

/**
 * One input an agent took into a topic, numbered in the order the server took
 * it. The Slack (team, channel, ts) is an alias, not the input's id. Holds no
 * message text.
 */
export const conversationInputs = pgTable(
  "conversation_inputs",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    // Of the same agent and workspace, which the receipt's insert checks.
    topicId: uuid("topic_id")
      .notNull()
      .references(() => conversationTopics.id),
    /** From 1 within the topic, in the order of receipt, never Slack's ts. */
    seq: integer().notNull(),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackTs: text("slack_ts"),
    // As on turns: `user` names a Werft user, `slack_bot` a Slack bot user.
    requesterKind: text("requester_kind").notNull(),
    requesterId: text("requester_id").notNull(),
    /**
     * The turn the input became. A web input is taken before it has one;
     * a Slack input always names one.
     */
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    /** Set on a web input only: the client's key for its retries. */
    clientMessageId: text("client_message_id"),
    /**
     * A buffered Slack message's text, held until `buffer_expires_at`, or a
     * web input's: a copy of its turn row's, kept while an image before
     * 0345 may still read it here.
     */
    body: text(),
    /** When a buffered `body` became an edit's text; null: never edited. */
    bodyEditedAt: timestamp("body_edited_at", { withTimezone: true }),
    /**
     * A web input's turn row, which holds its text. Written with the input
     * from 0345; an older one may have none.
     */
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
    // A web input's text's SHA-256, which a retry of its key is compared on.
    bodySha256: bytea("body_sha256"),
    slackMirror: text("slack_mirror").$type<ConversationInputSlackMirror>(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * Set on a buffered (unmentioned) Slack message only, with no turn: a reply
     * held for its judgment goes at this time, an overheard one once read.
     */
    bufferExpiresAt: timestamp("buffer_expires_at", { withTimezone: true }),
    /**
     * A buffered message's batch while one judges it, is past the channel's
     * cap with it, or has judged it. Null: not yet in a batch.
     */
    judgmentBatchId: uuid("judgment_batch_id").references(
      () => judgmentBatches.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [
    unique("conversation_inputs_seq_uniq").on(table.topicId, table.seq),
    check(
      "conversation_inputs_judgment_batch_check",
      sql`${table.judgmentBatchId} IS NULL OR ${table.bufferExpiresAt} IS NOT NULL`,
    ),
    index("conversation_inputs_judgment_batch_idx")
      .on(table.judgmentBatchId)
      .where(sql`${table.judgmentBatchId} IS NOT NULL`),
    uniqueIndex("conversation_inputs_client_message_uniq")
      .on(
        table.agentId,
        table.requesterKind,
        table.requesterId,
        table.clientMessageId,
      )
      .where(sql`${table.clientMessageId} IS NOT NULL`),
    // A Slack input has a turn and no web fields; a web input is a user's,
    // with its text, and from 0345 its turn row and the text's hash, and
    // whether Slack is to mirror it; a buffered Slack
    // message has its text, its poster and its end, and no turn. A NULL
    // operand makes "IN" NULL, which a CHECK passes; hence IS NOT NULL.
    check(
      "conversation_inputs_origin_check",
      sql`(${table.clientMessageId} IS NULL AND ${table.body} IS NULL AND ${table.slackMirror} IS NULL AND ${table.turnId} IS NOT NULL AND ${table.bufferExpiresAt} IS NULL AND ${table.conversationTurnId} IS NULL AND ${table.bodySha256} IS NULL) OR (${table.clientMessageId} IS NOT NULL AND ${table.clientMessageId} ~ '^[A-Za-z0-9_-]{1,128}$' AND ${table.requesterKind} = 'user' AND ${table.slackMirror} IS NOT NULL AND ${table.slackMirror} IN (${sql.raw(sqlList(CONVERSATION_INPUT_SLACK_MIRROR_VALUES))}) AND ${table.bufferExpiresAt} IS NULL AND ((${table.body} IS NOT NULL AND ${table.conversationTurnId} IS NULL AND ${table.bodySha256} IS NULL) OR (${table.conversationTurnId} IS NOT NULL AND ${table.bodySha256} IS NOT NULL AND octet_length(${table.bodySha256}) = 32))) OR (${table.bufferExpiresAt} IS NOT NULL AND ${table.clientMessageId} IS NULL AND ${table.slackMirror} IS NULL AND ${table.turnId} IS NULL AND ${table.body} IS NOT NULL AND ${table.slackTs} IS NOT NULL AND ${table.requesterKind} = 'slack_user' AND ${table.conversationTurnId} IS NULL AND ${table.bodySha256} IS NULL)`,
    ),
    foreignKey({
      name: "conversation_inputs_conversation_turn_fk",
      columns: [table.conversationTurnId],
      foreignColumns: [conversationTurns.id],
    }),
    index("conversation_inputs_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    // The web inputs still owed their Slack mirror, which the outbox walks.
    index("conversation_inputs_mirror_due_idx")
      .on(table.receivedAt)
      .where(
        sql`${table.slackMirror} = 'pending' AND ${table.slackTs} IS NULL`,
      ),
    // The buffer's expiry pass walks this.
    index("conversation_inputs_buffer_expiry_idx")
      .on(table.bufferExpiresAt)
      .where(sql`${table.bufferExpiresAt} IS NOT NULL`),
    // Unique per agent: two agents in one channel each take the message.
    unique("conversation_inputs_slack_uniq").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.slackTs,
    ),
    // For the delete marks, which name a message by workspace, not agent.
    index("conversation_inputs_slack_message_idx").on(
      table.workspaceId,
      table.slackTeamId,
      table.slackChannelId,
      table.slackTs,
    ),
    check("conversation_inputs_seq_check", sql`${table.seq} > 0`),
    check(
      "conversation_inputs_slack_check",
      sql`(${table.slackTeamId} IS NULL AND ${table.slackChannelId} IS NULL AND ${table.slackTs} IS NULL) OR (${table.slackTeamId} IS NOT NULL AND ${table.slackChannelId} IS NOT NULL AND ${table.slackTs} IS NOT NULL AND ${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$')`,
    ),
  ],
);

/**
 * How many held messages an agent lost in one Slack channel to the judgment
 * buffer's limit, oldest first, for the shadow records the limit is set by.
 * No message, text or poster: the count and when it last grew.
 */
export const judgmentBufferOverflows = pgTable(
  "judgment_buffer_overflows",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    droppedCount: bigint("dropped_count", { mode: "number" }).notNull(),
    lastDroppedAt: timestamp("last_dropped_at", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "judgment_buffer_overflows_pk",
      columns: [table.agentId, table.slackTeamId, table.slackChannelId],
    }),
    foreignKey({
      name: "judgment_buffer_overflows_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "judgment_buffer_overflows_count_check",
      sql`${table.droppedCount} > 0`,
    ),
    check(
      "judgment_buffer_overflows_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

/**
 * One batch of an agent's buffered messages in one Slack channel, closed for
 * M1's judgment. No text: the messages point at it. Kept past the cap's
 * window, then removed.
 */
export const judgmentBatches = pgTable(
  "judgment_batches",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    releaseId: text("release_id").notNull(),
    /** `judging`, `judged`, `failed` or `rate_limited` (past the cap). */
    state: text().notNull(),
    /** Set when judged: whether it called the model (a catch-up's: false). */
    modelCalled: boolean("model_called"),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "judgment_batches_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "judgment_batches_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "judgment_batches_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    check(
      "judgment_batches_state_check",
      sql`${table.state} IN ('judging', 'judged', 'failed', 'rate_limited') AND (${table.state} = 'judging') = (${table.endedAt} IS NULL) AND (${table.state} = 'judged') = (${table.modelCalled} IS NOT NULL)`,
    ),
    check(
      "judgment_batches_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
    // One judging batch per agent and channel, whichever replica closes it.
    uniqueIndex("judgment_batches_judging_uniq")
      .on(table.agentId, table.slackTeamId, table.slackChannelId)
      .where(sql`${table.state} = 'judging'`),
    // The cap's window.
    index("judgment_batches_channel_idx").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.closedAt,
    ),
    index("judgment_batches_closed_idx").on(table.closedAt),
  ],
);

/**
 * One M1 judgment: a batch's, or one unmentioned reply's with what
 * the current path did with it beside. Slack ts, codes and ids only, never
 * a message's text, a reason in words or the model's answer, so a deleted
 * message's mark never waits for it. A reply's row is written with its
 * turn (or its hold, for one with no turn) and judged after: `outcome` empty
 * until then. Its calls are the conversation_calls rows of `call_key`.
 */
export const conversationJudgments = pgTable(
  "conversation_judgments",
  {
    id: uuid().$type<ConversationJudgmentId>().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").$type<ConversationId>().notNull(),
    grade: text().$type<JudgmentGrade>().notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    /** The ts of each message judged, oldest first; none once voided. */
    refs: text().array().notNull(),
    /** What the judgment read, set when judged. */
    sources: jsonb().$type<StoredSourceSet>(),
    // A batch's, emptied when the batch is purged; the record stays.
    judgmentBatchId: uuid("judgment_batch_id"),
    // A reply's input, emptied when a held one is removed.
    inputId: uuid("input_id").$type<ConversationInputId>(),
    releaseId: text("release_id"),
    callKey: text("call_key").$type<ConversationCallKey>(),
    /** Calls issued for it, each reserved and settled on its own. */
    attempts: integer().notNull().default(0),
    promptVersion: integer("prompt_version").notNull(),
    outcome: text().$type<JudgmentRecordOutcome>(),
    decision: text().$type<M1Decision>(),
    reason: text().$type<JudgmentRecordReason>(),
    ruleDecision: text("rule_decision").$type<JudgmentRuleDecision>(),
    ruleReason: text("rule_reason").$type<JudgmentRuleReason>(),
    // What became of the summary line a batch's judgment gave; null: none.
    summary: text().$type<M1SummaryOutcome>(),
    // The one message of refs a `speak` answers; null otherwise and before it.
    targetTs: text("target_ts"),
    // An `m1_to_task` speak's alone; null otherwise, and before it (`tell`).
    taskReplyKind: text("task_reply_kind").$type<TaskReplyKind>(),
    // The agent's unasked turn made of it once the rollout was on: at most one.
    turnId: uuid("turn_id").$type<ConversationTurnId>(),
    // What became of it then: the turn's end, or why no turn was made.
    answer: text().$type<JudgmentAnswer>(),
    // The session whose work an `m1_to_task` reply was held for, as the
    // receive path read its thread; null on other grades and on records
    // written before it, read by the thread's links then.
    workSessionId: uuid("work_session_id"),
    // A reply's judge took it; one taken too long ago is given up.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    // Till then its judge waits out a 429, holding no slot and no call place.
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    judgedAt: timestamp("judged_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "conversation_judgments_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "conversation_judgments_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_judgments_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "conversation_judgments_batch_fk",
      columns: [table.judgmentBatchId],
      foreignColumns: [judgmentBatches.id],
    }).onDelete("set null"),
    foreignKey({
      name: "conversation_judgments_input_fk",
      columns: [table.inputId],
      foreignColumns: [conversationInputs.id],
    }).onDelete("set null"),
    // A delete of the conversation's records takes the turn and keeps the
    // judgment's record, as it keeps a batch's.
    foreignKey({
      name: "conversation_judgments_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("set null"),
    check(
      "conversation_judgments_grade_check",
      sql`${table.grade} IN (${sql.raw(sqlList(JUDGMENT_GRADE_VALUES))})`,
    ),
    check(
      "conversation_judgments_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND CASE WHEN ${table.outcome} = 'voided' THEN cardinality(${table.refs}) = 0 AND ${table.sources} IS NULL AND ${table.inputId} IS NULL ELSE cardinality(${table.refs}) >= 1 END`,
    ),
    // Judged all at once, and a reason of the outcome's own set: the model's
    // six for a judged one, which alone may speak, or a target reason for a
    // judged `quiet`. A voided one keeps no decision and, above, no place of
    // what it read.
    check(
      "conversation_judgments_verdict_check",
      sql`CASE ${table.outcome}
        WHEN 'judged' THEN ${table.decision} IN (${sql.raw(sqlList(M1_DECISION_VALUES))}) AND (${table.reason} IN (${sql.raw(sqlList(M1_MODEL_REASON_VALUES))}) OR (${table.decision} = 'quiet' AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_TARGET_REASON_VALUES))})))
        WHEN 'not_called' THEN ${table.decision} = 'quiet' AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_NOT_CALLED_REASON_VALUES))})
        WHEN 'failed' THEN ${table.decision} = 'quiet' AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_FAILED_REASON_VALUES))})
        WHEN 'voided' THEN ${table.decision} IS NULL AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_VOIDED_REASON_VALUES))})
        ELSE ${table.outcome} IS NULL AND ${table.decision} IS NULL AND ${table.reason} IS NULL
      END AND (${table.outcome} IS NULL) = (${table.judgedAt} IS NULL)`,
    ),
    // A batch is written judged and has no current path beside it; a reply
    // has the rule's answer, or none when it makes no turn.
    check(
      "conversation_judgments_rule_check",
      sql`CASE WHEN ${table.grade} = 'buffer_m1'
        THEN ${table.ruleDecision} IS NULL AND ${table.ruleReason} IS NULL AND ${table.outcome} IS NOT NULL
        ELSE ${table.ruleDecision} IN (${sql.raw(sqlList(JUDGMENT_RULE_DECISION_VALUES))}) AND ${table.ruleReason} IN (${sql.raw(sqlList(JUDGMENT_RULE_REASON_VALUES))}) AND (${table.ruleDecision} = 'none') = (${table.grade} = 'm1_engaged')
      END`,
    ),
    check(
      "conversation_judgments_call_check",
      sql`${table.attempts} >= 0 AND (${table.callKey} IS NULL OR ${table.callKey} ~ '^[A-Za-z0-9_-]{1,128}:m1$') AND (${table.attempts} = 0 OR ${table.callKey} IS NOT NULL)`,
    ),
    // Only a batch's answered judgment gives a summary line.
    check(
      "conversation_judgments_summary_check",
      sql`${table.summary} IS NULL OR (${table.summary} IN (${sql.raw(sqlList(M1_SUMMARY_OUTCOME_VALUES))}) AND ${table.grade} = 'buffer_m1' AND ${table.outcome} = 'judged')`,
    ),
    // Only a judgment that spoke names what it answers, one it judged; a
    // turn and its end follow from that alone.
    check(
      "conversation_judgments_answer_check",
      sql`(${table.targetTs} IS NULL OR (${table.outcome} = 'judged' AND ${table.decision} = 'speak' AND ${table.targetTs} = ANY(${table.refs})) IS TRUE) AND (${table.turnId} IS NULL OR ${table.targetTs} IS NOT NULL) AND (${table.answer} IS NULL OR (${table.targetTs} IS NOT NULL AND ${table.answer} IN (${sql.raw(sqlList(JUDGMENT_ANSWER_VALUES))})))`,
    ),
    check(
      "conversation_judgments_task_reply_kind_check",
      sql`${table.taskReplyKind} IS NULL OR (${table.taskReplyKind} IN (${sql.raw(sqlList(TASK_REPLY_KIND_VALUES))}) AND ${table.grade} = 'm1_to_task' AND ${table.outcome} = 'judged' AND ${table.decision} = 'speak')`,
    ),
    // One unasked turn per judgment.
    uniqueIndex("conversation_judgments_turn_uniq")
      .on(table.turnId)
      .where(sql`${table.turnId} IS NOT NULL`),
    // A reply is judged once.
    uniqueIndex("conversation_judgments_input_uniq")
      .on(table.inputId)
      .where(sql`${table.inputId} IS NOT NULL`),
    // The replies waiting for their judge.
    index("conversation_judgments_waiting_idx")
      .on(table.createdAt)
      .where(sql`${table.outcome} IS NULL`),
    // A channel's records, newest last: its counts and the M1 cap's window.
    index("conversation_judgments_channel_idx").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.createdAt,
    ),
    index("conversation_judgments_batch_idx")
      .on(table.judgmentBatchId)
      .where(sql`${table.judgmentBatchId} IS NOT NULL`),
  ],
);

/** Per agent and Slack channel: what went unjudged or unrun, by why. */
export const judgmentChannelTallies = pgTable(
  "judgment_channel_tallies",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    rateLimitedCount: bigint("rate_limited_count", { mode: "number" })
      .notNull()
      .default(0),
    unjudgedCount: bigint("unjudged_count", { mode: "number" })
      .notNull()
      .default(0),
    staleCount: bigint("stale_count", { mode: "number" }).notNull().default(0),
    crowded: bigint("crowded_count", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "judgment_channel_tallies_pk",
      columns: [table.agentId, table.slackTeamId, table.slackChannelId],
    }),
    foreignKey({
      name: "judgment_channel_tallies_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "judgment_channel_tallies_count_check",
      sql`${table.rateLimitedCount} >= 0 AND ${table.unjudgedCount} >= 0`,
    ),
    check(
      "judgment_channel_tallies_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

/**
 * That an agent took part in a Slack message: no text, no thread, no link.
 * The thread is held once, by the session's link or the conversation turn the
 * row points at, exactly one of the two.
 */
export const conversationEngagements = pgTable(
  "conversation_engagements",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    kind: text().$type<EngagementKind>().notNull(),
    sessionId: uuid("session_id").references(() => sessions.id),
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // One row per agent and message, so taking a message again adds none.
    primaryKey({
      columns: [table.agentId, table.teamId, table.channelId, table.ts],
    }),
    foreignKey({
      name: "conversation_engagements_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // For the delete marks, which name a message by workspace, not agent.
    index("conversation_engagements_message_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    // The engaged-thread lookup comes from the session's link.
    index("conversation_engagements_session_idx").on(table.sessionId),
    foreignKey({
      name: "conversation_engagements_conversation_turn_fk",
      columns: [table.conversationTurnId],
      foreignColumns: [conversationTurns.id],
    }),
    index("conversation_engagements_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    check(
      "conversation_engagements_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(ENGAGEMENT_KIND_VALUES))})`,
    ),
    check(
      "conversation_engagements_target_check",
      sql`num_nonnulls(${table.sessionId}, ${table.conversationTurnId}) = 1`,
    ),
    check(
      "conversation_engagements_slack_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.ts} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);

// One channel's summary, shared by every agent in the channel. `version`
// goes one up on every change: a line added, folded or reverted, or one
// removed because its source message was deleted or edited. Version 0 is
// the empty summary a channel starts at. A fold claims the summary until
// `fold_claimed_until` and releases it when done; while a claim stands no
// other fold takes it, and a fold that never releases lets the next one in
// once that time passes. `fold_tried_at` is when
// the last one started, spacing them out whatever became of it.
export const channelSummaries = pgTable(
  "channel_summaries",
  {
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    version: bigint({ mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    foldClaimedUntil: timestamp("fold_claimed_until", { withTimezone: true }),
    foldTriedAt: timestamp("fold_tried_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.teamId, table.channelId],
    }),
    foreignKey({
      name: "channel_summaries_channel_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelContexts.workspaceId,
        channelContexts.teamId,
        channelContexts.channelId,
      ],
    }),
    check("channel_summaries_version_check", sql`${table.version} >= 0`),
  ],
);

// When each version of a channel summary was made. A version current at any
// time in the last 7 days is kept; the reconciler removes older ones, their
// rows here and the lines no kept version holds. A revert needs its row.
export const channelSummaryVersions = pgTable(
  "channel_summary_versions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    version: bigint({ mode: "number" }).notNull(),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.teamId,
        table.channelId,
        table.version,
      ],
    }),
    foreignKey({
      name: "channel_summary_versions_summary_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelSummaries.workspaceId,
        channelSummaries.teamId,
        channelSummaries.channelId,
      ],
    }).onDelete("cascade"),
    index("channel_summary_versions_made_idx").on(table.madeAt),
  ],
);

// A line of a channel summary: the agent's own words, never a message's
// text. It is in every version from `from_version` up to, not including,
// `to_version` (null: the current one too). A revert brings a line back as
// a copy, so a row's versions are one run; a copy keeps its original's
// origin_id (a new line's is its own id), by which a revert knows a line it
// would bring back is there already.
export const channelSummaryLines = pgTable(
  "channel_summary_lines",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    originId: uuid("origin_id").notNull(),
    text: text().notNull(),
    writtenByAgentId: uuid("written_by_agent_id").notNull(),
    writtenAt: timestamp("written_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Orders lines written at the same time. A copy keeps its original's
    // written_at and ordinal, so a revert keeps the lines' order.
    ordinal: bigint({ mode: "number" }).generatedByDefaultAsIdentity(),
    fromVersion: bigint("from_version", { mode: "number" }).notNull(),
    toVersion: bigint("to_version", { mode: "number" }),
  },
  (table) => [
    foreignKey({
      name: "channel_summary_lines_summary_fk",
      columns: [table.workspaceId, table.teamId, table.channelId],
      foreignColumns: [
        channelSummaries.workspaceId,
        channelSummaries.teamId,
        channelSummaries.channelId,
      ],
    }),
    foreignKey({
      name: "channel_summary_lines_agent_fk",
      columns: [table.workspaceId, table.writtenByAgentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    index("channel_summary_lines_summary_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.fromVersion,
    ),
    check(
      "channel_summary_lines_text_check",
      sql`char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(CHANNEL_SUMMARY_LINE_TEXT_MAX))}`,
    ),
    check(
      "channel_summary_lines_versions_check",
      sql`${table.fromVersion} >= 1 AND (${table.toVersion} IS NULL OR ${table.toVersion} > ${table.fromVersion})`,
    ),
  ],
);

// The Slack messages a summary line came from, and who said each, as the server
// read them off the input rows, else as an earlier line of the channel kept
// them, else with an unknown speaker. No foreign key to the input: an input row
// may go before the line does. A delete mark of the message removes the line,
// and so does an edit mark newer than the text it read.
export const channelSummaryLineSources = pgTable(
  "channel_summary_line_sources",
  {
    lineId: uuid("line_id")
      .notNull()
      .references(() => channelSummaryLines.id, { onDelete: "cascade" }),
    inputId: uuid("input_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    // As on conversation_inputs: requester_kind and requester_id.
    speakerKind: text("speaker_kind").notNull(),
    speakerId: text("speaker_id").notNull(),
    // When the text read was last edited; null: the message's ts. An edit
    // mark after it removes the line, one at or before it does not.
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.lineId, table.inputId] }),
    // For the delete and edit marks, which name a message by workspace.
    index("channel_summary_line_sources_message_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    check(
      "channel_summary_line_sources_slack_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.ts} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);

export const agentVersions = pgTable(
  "agent_versions",
  {
    id: uuid().primaryKey(),
    agentId: uuid("agent_id")
      .notNull()
      .references((): AnyPgColumn => agents.id),
    versionNo: integer("version_no").notNull(),
    card: jsonb().notNull(),
    contentSha256: text("content_sha256").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_versions_number_idx").on(table.agentId, table.versionNo),
    uniqueIndex("agent_versions_content_idx").on(
      table.agentId,
      table.contentSha256,
    ),
    unique("agent_versions_agent_id_key").on(table.agentId, table.id),
    check("agent_versions_number_check", sql`${table.versionNo} > 0`),
    check(
      "agent_versions_content_check",
      sql`${table.contentSha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const agentReleases = pgTable(
  "agent_releases",
  {
    // deriveReleaseId: a hash of every column below up to instructions_snapshot.
    id: text().primaryKey(),
    agentId: uuid("agent_id")
      .notNull()
      .references((): AnyPgColumn => agents.id),
    versionId: uuid("version_id").notNull(),
    cardSha256: text("card_sha256").notNull(),
    // The provider connection the release's model is called through.
    connectionId: text("connection_id").notNull(),
    repositoryId: text("repository_id"),
    runtimeConfigSnapshot: jsonb("runtime_config_snapshot").notNull(),
    effectiveTools: jsonb("effective_tools").notNull(),
    policyPins: jsonb("policy_pins").notNull().default({}),
    // releaseInstructionsSchema; null on a release made before it was taken.
    instructionsSnapshot: jsonb("instructions_snapshot"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    // No code reads or writes it. It stays until no release in the support
    // window reads it, then a contract migration drops it with its check.
    note: text(),
    // What a session of the release runs, derived from the columns above
    // and the connection (agents/release-spec.ts): `spec_source` keeps the
    // inputs, `runtime_spec` what they mean, each with its digest.
    runtimeSpec: jsonb("runtime_spec")
      .$type<Record<string, unknown>>()
      .notNull(),
    specSource: jsonb("spec_source").$type<Record<string, unknown>>().notNull(),
    specSourceDigest: text("spec_source_digest").notNull(),
    specDigest: text("spec_digest").notNull(),
  },
  (table) => [
    foreignKey({
      name: "agent_releases_version_fk",
      columns: [table.agentId, table.versionId],
      foreignColumns: [agentVersions.agentId, agentVersions.id],
    }),
    unique("agent_releases_agent_id_key").on(table.agentId, table.id),
    check(
      "agent_releases_approval_check",
      sql`(${table.approvedBy} IS NULL) = (${table.approvedAt} IS NULL)`,
    ),
    check(
      "agent_releases_note_check",
      sql`${table.note} IS NULL OR char_length(${table.note}) BETWEEN 1 AND 200`,
    ),
  ],
);

/** Why a session link closed: done, cancelled, failed, or left idle. */
export const SESSION_LINK_CLOSED_REASONS = [
  "completed",
  "cancelled",
  "failed",
  "abandoned",
] as const;
export type SessionLinkClosedReason =
  (typeof SESSION_LINK_CLOSED_REASONS)[number];

export const sessionLinks = pgTable(
  "session_links",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").references(() => sessions.id),
    surface: text().$type<"slack">().notNull().default("slack"),
    installationId: uuid("installation_id").notNull(),
    surfaceBindingId: uuid("surface_binding_id")
      .notNull()
      .references(() => surfaceBindings.id),
    surfaceRef: text("surface_ref").notNull(),
    channelId: text("channel_id").notNull(),
    threadId: text("thread_id").notNull(),
    /**
     * The message whose turn opens the session: its other event (Slack sends
     * a mention as `app_mention` and as `message`) replays that turn.
     */
    openedByTs: text("opened_by_ts").notNull(),
    agentId: uuid("agent_id").notNull(),
    releaseId: text("release_id").notNull(),
    role: text().$type<"primary" | "mirror">().notNull().default("primary"),
    /**
     * Read by hosts from before the three columns below. This release reads it
     * only to keep a `summary` link the start pass has not moved silent.
     */
    visibility: text().$type<"full" | "summary">().notNull().default("full"),
    /** Null: the binding's `report_mode`. Gates replies, failures and notices. */
    reportMode: text("report_mode").$type<SessionLinkReportMode>(),
    /** Whether an input asked from the web or the API shows in the thread. */
    mirrorInstructions: boolean("mirror_instructions").notNull().default(true),
    /** Whether approval cards and questions go to the thread. */
    postPrompts: boolean("post_prompts").notNull().default(true),
    muted: boolean().notNull().default(false),
    revision: integer().notNull().default(1),
    /**
     * The Slack outbox's mark: every turn up to this sequence needs nothing
     * more from it, so its pass reads only the turns after.
     */
    answeredThrough: integer("answered_through").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * Set when the link's work ends; the row stays as the thread's history.
     * Null while open. `revoked_at` is not a close: it keeps the thread blocked.
     */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedReason: text("closed_reason").$type<SessionLinkClosedReason>(),
  },
  (table) => [
    foreignKey({
      name: "session_links_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "session_links_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "session_links_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    // One open link per thread and per session; closed ones are history.
    uniqueIndex("session_links_open_surface_ref_uniq")
      .on(table.installationId, table.surfaceRef)
      .where(sql`${table.closedAt} IS NULL`),
    uniqueIndex("session_links_open_session_uniq")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL AND ${table.closedAt} IS NULL`),
    // Links closed lately, which still take the follow-ups of answers
    // stored before they closed (afterTurnReplies).
    index("session_links_recent_closed_idx")
      .on(table.closedAt)
      .where(sql`${table.closedAt} IS NOT NULL`),
    // A thread's closed links, where a stop's message replayed after its
    // link closed is found done.
    index("session_links_closed_surface_ref_idx")
      .on(table.installationId, table.surfaceRef)
      .where(sql`${table.closedAt} IS NOT NULL`),
    // A thread's open task session, which the turn list reads per turn.
    index("session_links_open_thread_idx")
      .on(table.workspaceId, table.agentId, table.channelId, table.threadId)
      .where(
        sql`${table.sessionId} IS NOT NULL AND ${table.closedAt} IS NULL AND ${table.revokedAt} IS NULL`,
      ),
    check(
      "session_links_closed_check",
      sql`(${table.closedAt} IS NULL) = (${table.closedReason} IS NULL)`,
    ),
    check(
      "session_links_closed_reason_check",
      sql`${table.closedReason} IN (${sqlLiterals(SESSION_LINK_CLOSED_REASONS)})`,
    ),
    check("session_links_surface_check", sql`${table.surface} = 'slack'`),
    check(
      "session_links_role_check",
      sql`${table.role} IN (${sqlLiterals(SESSION_LINK_ROLE_VALUES)})`,
    ),
    check(
      "session_links_visibility_check",
      sql`${table.visibility} IN (${sqlLiterals(SESSION_LINK_VISIBILITY_VALUES)})`,
    ),
    check(
      "session_links_report_mode_check",
      sql`${table.reportMode} IS NULL OR ${table.reportMode} IN (${sqlLiterals(SESSION_LINK_REPORT_MODE_VALUES)})`,
    ),
    check("session_links_revision_check", sql`${table.revision} >= 1`),
  ],
);

// What the `slack` role sends: a linked turn's answer, its failure or input
// notice, and refusals. A row whose send was under way when its lease ran out
// becomes `uncertain` and is never sent again.
export const slackOutbox = pgTable(
  "slack_outbox",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id").notNull(),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    installationId: uuid("installation_id").notNull(),
    kind: text().$type<SurfaceOutboxKind>().notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    slackUserId: text("slack_user_id"),
    sessionId: uuid("session_id").references(() => sessions.id),
    /** The session link this row reports to; null on rows written before it. */
    sessionLinkId: uuid("session_link_id"),
    /** The text before Slack controls are escaped, and the link it carries. */
    body: jsonb().$type<SurfaceOutboxBody>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text().$type<SurfaceOutboxStatus>().notNull().default("pending"),
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** Claims so far. */
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    slackTs: text("slack_ts"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Send order: rows enqueued within one clock tick still go in order.
    seq: bigserial({ mode: "number" }).notNull(),
    // A sent card's redraws once its request moves on:
    // `due` to redraw, `settled` once an end state went out, `abandoned` when
    // Slack will take no more edits.
    settleState: text("settle_state"),
    /** What the posted card shows now: `open`, `reject_only` or an end state. */
    settleRendered: text("settle_rendered"),
    /** Set just before an edit; left behind, its outcome is unknown. */
    settleInflightAt: timestamp("settle_inflight_at", { withTimezone: true }),
    settleUncertainRev: integer("settle_uncertain_rev").notNull().default(0),
    settleUncertainLatestAt: timestamp("settle_uncertain_latest_at", {
      withTimezone: true,
    }),
    settleClaimToken: uuid("settle_claim_token"),
    settleLeaseExpiresAt: timestamp("settle_lease_expires_at", {
      withTimezone: true,
    }),
    settleAttempts: integer("settle_attempts").notNull().default(0),
    settleNextAt: timestamp("settle_next_at", { withTimezone: true }),
    settleError: text("settle_error"),
    /** The sources of the turn the row answers or tells of; null for none. */
    sources: jsonb().$type<StoredSourceSet>(),
    /** That turn's public id; null for none, and on rows written before it. */
    sourcesTurn: integer("sources_turn"),
    /** The web input an `input_mirror` row shows in Slack; set on it alone. */
    inputId: uuid("input_id").$type<ConversationInputId>(),
    /**
     * An `input_mirror` row's own value, sent as its post's message
     * metadata; a send again is a new row with a new one.
     */
    correlationId: uuid("correlation_id").$type<SlackMirrorCorrelationId>(),
    /**
     * Set while the row waits for this web input's Slack post: it goes into
     * the thread that post is in, which has no ts yet. Cleared when the post
     * is known, the thread written in; left on a row closed unsent.
     */
    heldForInputId: uuid("held_for_input_id").$type<ConversationInputId>(),
    /** The progress message a `progress` row updates; set on it alone. */
    progressKey: text("progress_key"),
    /**
     * The post a `progress` row's send edits, read when the send began; null
     * when it posts. A sent row whose `slack_ts` differs put the message up
     * again.
     */
    progressTs: text("progress_ts"),
    /**
     * The conversation turn a `conversation_reply` row answers; set on it
     * alone. No foreign key: deleting conversation records takes the turn
     * and leaves what was already sent.
     */
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
  },
  (table) => [
    unique("slack_outbox_dedupe_key").on(table.dedupeKey),
    index("slack_outbox_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    check(
      "slack_outbox_settle_state_check",
      sql`${table.settleState} IN ('due', 'settled', 'abandoned')`,
    ),
    check(
      "slack_outbox_settle_claim_check",
      sql`(${table.settleClaimToken} IS NULL) = (${table.settleLeaseExpiresAt} IS NULL)`,
    ),
    // The cards a redraw may still be owed: few, as an end state leaves it.
    index("slack_outbox_settle_idx")
      .on(table.settleNextAt)
      .where(
        sql`${table.kind} = 'input_notice' AND ${table.status} = 'sent' AND ${table.settleState} IS DISTINCT FROM 'abandoned' AND (${table.settleState} IS DISTINCT FROM 'settled' OR ${table.settleUncertainLatestAt} IS NOT NULL)`,
      ),
    foreignKey({
      name: "slack_outbox_session_link_fk",
      columns: [table.sessionLinkId],
      foreignColumns: [sessionLinks.id],
    }),
    foreignKey({
      name: "slack_outbox_input_fk",
      columns: [table.inputId],
      foreignColumns: [conversationInputs.id],
    }),
    check(
      "slack_outbox_input_check",
      sql`(${table.kind} = 'input_mirror') = (${table.inputId} IS NOT NULL)`,
    ),
    foreignKey({
      name: "slack_outbox_held_for_input_fk",
      columns: [table.heldForInputId],
      foreignColumns: [conversationInputs.id],
    }),
    // A mirror is never held for itself or another input.
    check(
      "slack_outbox_correlation_check",
      sql`(${table.correlationId} IS NULL OR ${table.kind} = 'input_mirror') AND (${table.heldForInputId} IS NULL OR ${table.kind} <> 'input_mirror')`,
    ),
    // The rows waiting for an input's post, which its settle releases.
    index("slack_outbox_held_idx")
      .on(table.heldForInputId)
      .where(sql`${table.heldForInputId} IS NOT NULL`),
    // The mirrors in flight or uncertain a post Slack sends back may name.
    index("slack_outbox_correlation_idx")
      .on(table.correlationId)
      .where(
        sql`${table.correlationId} IS NOT NULL AND ${table.status} IN ('sending', 'uncertain')`,
      ),
    foreignKey({
      name: "slack_outbox_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "slack_outbox_kind_check",
      sql`${table.kind} IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm')`,
    ),
    // A conversation's answer has a turn and no session, and always goes in
    // a thread: never at the top of a channel.
    check(
      "slack_outbox_conversation_reply_check",
      sql`(${table.kind} = 'conversation_reply') = (${table.conversationTurnId} IS NOT NULL) AND (${table.kind} <> 'conversation_reply' OR (${table.sessionId} IS NULL AND ${table.sessionLinkId} IS NULL AND ${table.threadTs} <> ''))`,
    ),
    check(
      "slack_outbox_progress_check",
      sql`(${table.kind} = 'progress') = (${table.progressKey} IS NOT NULL) AND (${table.progressTs} IS NULL OR ${table.kind} = 'progress')`,
    ),
    // A progress message's rows, read whenever one of them is claimed.
    index("slack_outbox_progress_idx")
      .on(table.installationId, table.progressKey, table.seq)
      .where(sql`${table.progressKey} IS NOT NULL`),
    check(
      "slack_outbox_status_check",
      sql`${table.status} IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'voided_by_delete')`,
    ),
    // slackOutboxChannelRefused: no row names a Slack user as its channel
    // but an approval wait's direct message (and a model notice's, which
    // fails at send).
    check(
      "slack_outbox_channel_check",
      sql`${table.channelId} !~ '^[UW]' OR ${table.kind} IN ('model_notice', 'approval_dm')`,
    ),
    check(
      "slack_outbox_user_check",
      sql`(${table.kind} = 'notice') = (${table.slackUserId} IS NOT NULL)`,
    ),
    check(
      "slack_outbox_claim_check",
      // A claimed row stays `pending` until its send begins.
      sql`(${table.claimToken} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND (${table.status} IN ('pending', 'sending') OR ${table.claimToken} IS NULL) AND (${table.status} <> 'sending' OR ${table.claimToken} IS NOT NULL)`,
    ),
    index("slack_outbox_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    index("slack_outbox_sending_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'sending'`),
    index("slack_outbox_session_idx").on(table.sessionId),
    // The input_fk check on every conversation_inputs delete (the judgment
    // buffer's purge) reads this rather than the whole outbox.
    index("slack_outbox_input_idx")
      .on(table.inputId)
      .where(sql`${table.inputId} IS NOT NULL`),
    index("slack_outbox_uncertain_idx")
      .on(table.seq)
      .where(sql`${table.status} = 'uncertain' AND ${table.kind} = 'reply'`),
  ],
);

// Slack's rate limits, as its 429s told them, and the spacing of an install's
// progress edits: until `blocked_until` the outbox sends nothing an install's
// `scope` covers, from any replica. `scope` is `channel:<id>` (posts into one
// channel) or a method (`chat.update`, `reactions.add`), whose limit is
// the install's.
export const slackOutboxRateBlocks = pgTable(
  "slack_outbox_rate_blocks",
  {
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id, { onDelete: "cascade" }),
    scope: text().notNull(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.installationId, table.scope] })],
);

// The thread status the `slack` role last sent for a session link, and what
// changed since. Writes that change a session's state raise dirty_rev from
// triggers (migration 0225); one writer at a time, under the lease, sends the
// status computed after the last change.
export const slackThreadStatus = pgTable(
  "slack_thread_status",
  {
    sessionLinkId: uuid("session_link_id")
      .primaryKey()
      .references(() => sessionLinks.id, { onDelete: "cascade" }),
    dirtyRev: bigint("dirty_rev", { mode: "number" }).notNull().default(1),
    sentRev: bigint("sent_rev", { mode: "number" }).notNull().default(0),
    /** Null until a send succeeds; differs from every computed status. */
    sentStatus: text("sent_status"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    nextAt: timestamp("next_at", { withTimezone: true }),
    /** Set just before a send; left behind, its outcome is unknown. */
    inflightAt: timestamp("inflight_at", { withTimezone: true }),
    uncertainRev: integer("uncertain_rev").notNull().default(0),
    uncertainLatestAt: timestamp("uncertain_latest_at", { withTimezone: true }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "slack_thread_status_claim_check",
      sql`(${table.claimToken} IS NULL) = (${table.leaseExpiresAt} IS NULL)`,
    ),
    check(
      "slack_thread_status_disabled_check",
      sql`(${table.disabledReason} IS NULL) = (${table.disabledAt} IS NULL)`,
    ),
    index("slack_thread_status_reconciled_idx").on(table.reconciledAt),
  ],
);

// A Slack thread a conversation turn handed a message from to an open task
// in another thread: one row a thread, naming the task the thread
// last handed to. The task's reports go to its own thread alone; this row
// keeps the pointer line in the mirror thread to one per change of task,
// which `rev` counts. Slack ids only, never text.
export const taskThreadMirrors = pgTable(
  "task_thread_mirrors",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    rev: integer().notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("task_thread_mirrors_thread_idx").on(
      table.installationId,
      table.channelId,
      table.threadTs,
    ),
    index("task_thread_mirrors_session_idx").on(table.sessionId),
    check("task_thread_mirrors_rev_check", sql`${table.rev} >= 1`),
  ],
);

// The name of a credential an agent may use, never its value. A row is revoked,
// not deleted, so a later session start sees the binding is gone while the
// receipt keeps who bound it.
export const credentialBindings = pgTable(
  "credential_bindings",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    credentialRef: text("credential_ref").notNull(),
    target: text().notNull(),
    // An agent or an agent identity; the identity table comes later, so the
    // target has no foreign key and the store checks it exists.
    targetId: uuid("target_id").notNull(),
    boundBy: uuid("bound_by")
      .notNull()
      .references(() => users.id),
    boundAt: timestamp("bound_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("credential_bindings_live_idx")
      .on(table.target, table.targetId, table.credentialRef)
      .where(sql`${table.revokedAt} IS NULL`),
    index("credential_bindings_ref_idx")
      .on(table.workspaceId, table.credentialRef)
      .where(sql`${table.revokedAt} IS NULL`),
    check(
      "credential_bindings_target_check",
      sql`${table.target} IN (${sql.raw(sqlList(CREDENTIAL_BINDING_TARGETS))})`,
    ),
    check(
      "credential_bindings_ref_check",
      sql`${table.credentialRef} ~ ${sql.raw(`'${CREDENTIAL_REF_PATTERN}'`)}`,
    ),
  ],
);

// Kept equal to the platform port's lists by extension-bundles.integration.test.ts.
export const EXTENSION_BUNDLE_REVIEWS = [
  "pending",
  "approved",
  "rejected",
  "superseded",
] as const;
export const EXTENSION_BUNDLE_SOURCES = ["upload", "github"] as const;

// A skill-only extension bundle, registered once per workspace and digest.
// `digest` is the sha256 of the validator's canonical file list; every other
// column is bookkeeping, so a review or a label never moves it. The files are
// in the object store at workspaces/<id>/bundles/<digest>.tar. Workspace-owned
// bundles only.
export const extensionBundles = pgTable(
  "extension_bundles",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    digest: text().notNull(),
    label: text().notNull(),
    source: text().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    manifest: jsonb().notNull(),
    review: text().notNull().default("pending"),
    // Null on a version the Git sync made; `git.trigger` says what started it.
    registeredBy: uuid("registered_by").references(() => users.id),
    // Where a GitHub version was read: repository id, path, ref, commit and
    // what started the check.
    git: jsonb(),
    registeredAt: timestamp("registered_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // A skill's registration order within its name (1, 2, …). Null on a
    // bundle from before skills, whose name is its slug.
    version: integer(),
    archivedBy: uuid("archived_by").references(() => users.id),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // The skill's current version: what a following attachment resolves to.
    current: boolean().notNull().default(false),
    // A registered repository's version: what its gate passed it against, kept
    // with the version so an approval reads the pass of the bytes it approves.
    gate: jsonb(),
    // Approved by a gate with no person, before a manager's approval was
    // asked of a repository's version: it stays in use while it is current.
    gateAutoApproved: boolean("gate_auto_approved").notNull().default(false),
  },
  (table) => [
    uniqueIndex("extension_bundles_workspace_digest_idx").on(
      table.workspaceId,
      table.digest,
    ),
    uniqueIndex("extension_bundles_workspace_name_version_idx")
      .on(table.workspaceId, table.name, table.version)
      .where(sql`${table.version} IS NOT NULL`),
    uniqueIndex("extension_bundles_workspace_name_current_idx")
      .on(table.workspaceId, table.name)
      .where(sql`${table.current}`),
    check(
      "extension_bundles_current_check",
      sql`NOT ${table.current} OR (${table.review} = 'approved' AND ${table.archivedAt} IS NULL AND ${table.version} IS NOT NULL)`,
    ),
    // A GitHub version is current by a person's approval; a host that makes
    // one current with no one behind it fails here instead.
    check(
      "extension_bundles_git_approval_check",
      sql`NOT ${table.current} OR ${table.git} IS NULL OR ${table.reviewedBy} IS NOT NULL OR ${table.gateAutoApproved}`,
    ),
    check(
      "extension_bundles_version_check",
      sql`${table.version} IS NULL OR ${table.version} >= 1`,
    ),
    check(
      "extension_bundles_archive_actor_check",
      sql`(${table.archivedBy} IS NULL) = (${table.archivedAt} IS NULL)`,
    ),
    check(
      "extension_bundles_digest_check",
      sql`${table.digest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "extension_bundles_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
    check(
      "extension_bundles_label_check",
      sql`char_length(${table.label}) BETWEEN 1 AND 200`,
    ),
    check(
      "extension_bundles_source_check",
      sql`${table.source} IN (${sql.raw(sqlList(EXTENSION_BUNDLE_SOURCES))})`,
    ),
    check(
      "extension_bundles_review_check",
      sql`${table.review} IN (${sql.raw(sqlList(EXTENSION_BUNDLE_REVIEWS))})`,
    ),
    check(
      "extension_bundles_review_actor_check",
      sql`(${table.review} = 'pending') = (${table.reviewedAt} IS NULL) AND (${table.reviewedBy} IS NULL OR ${table.reviewedAt} IS NOT NULL)`,
    ),
    // Only the sync approves without a person: under auto-approve. A version
    // the sync's approval superseded has no person either.
    check(
      "extension_bundles_auto_review_check",
      sql`${table.reviewedAt} IS NULL OR ${table.reviewedBy} IS NOT NULL OR (${table.review} = 'approved' AND ${table.git} IS NOT NULL) OR ${table.review} = 'superseded'`,
    ),
    check("extension_bundles_size_check", sql`${table.sizeBytes} > 0`),
    check(
      "extension_bundles_manifest_check",
      sql`jsonb_typeof(${table.manifest}) = 'object'`,
    ),
    check(
      "extension_bundles_git_check",
      sql`(${table.git} IS NULL OR ${table.source} = 'github') AND (${table.registeredBy} IS NOT NULL OR ${table.git} IS NOT NULL)`,
    ),
  ],
);

// A skill registered from GitHub: its source
// is fixed by the first registration, and its later versions come only from
// the sync's check, at most one of which runs for a skill at a time.
export const skillGitSources = pgTable(
  "skill_git_sources",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    // The author App connection that reads it; a removed connection leaves
    // its row soft-deleted, so the id stays and the check reports it gone.
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    // `installation`: that installation covers the repository. `public`: the
    // App is not installed there, and the installation is another of its own
    // whose token reads the public repository.
    access: text().notNull().default("installation"),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    repository: text().notNull(),
    path: text().notNull(),
    ref: text().notNull(),
    syncEnabled: boolean("sync_enabled").notNull().default(true),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastCheck: jsonb("last_check"),
    // A check holds the skill until then; a replica that died mid-check
    // lets it go when it passes.
    checkingUntil: timestamp("checking_until", { withTimezone: true }),
    // Which check holds it: one whose lease was taken over writes nothing.
    checkingToken: uuid("checking_token"),
    // The trigger that arrived while a check ran: it runs once more after.
    checkAgain: jsonb("check_again"),
    // Auto-approve: one manager turns it on and fills both user columns;
    // `requested` is from when a second manager consented.
    autoApprove: text("auto_approve").notNull().default("off"),
    autoApproveRequestedBy: uuid("auto_approve_requested_by").references(
      () => users.id,
    ),
    autoApproveConsentedBy: uuid("auto_approve_consented_by").references(
      () => users.id,
    ),
    // The receipt that last changed settings while on (turning it on, a
    // pause, a resume): a check that read them under another approves nothing.
    autoApproveGrantId: uuid("auto_approve_grant_id"),
    // The grant again, written only by a host that approves on the fixed-rule
    // checks alone. A host from before writes the grant and not this, so
    // what it turned on, or paused and resumed, reads as off.
    autoApproveChecksGrantId: uuid("auto_approve_checks_grant_id"),
    // The skill repository this skill was switched on in. A skill registered on
    // its own by path is gone: a host from before that writes one fails here.
    repositorySourceId: uuid("repository_source_id")
      .notNull()
      .references(() => skillRepositories.id),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.name] }),
    index("skill_git_sources_push_idx").on(
      table.installationId,
      table.repositoryId,
    ),
    index("skill_git_sources_due_idx").on(table.lastCheckedAt),
    check(
      "skill_git_sources_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
    // A registered repository's skill is named `<source>:<name>`, a skill
    // registered on its own never is: a host from before that computes a
    // bare name for a repository's directory fails here.
    check(
      "skill_git_sources_repository_name_check",
      sql`(${table.repositorySourceId} IS NULL) = (strpos(${table.name}, ':') = 0)`,
    ),
    check(
      "skill_git_sources_ids_check",
      sql`${table.installationId} > 0 AND ${table.repositoryId} > 0`,
    ),
    check(
      "skill_git_sources_access_check",
      sql`${table.access} IN ('installation', 'public')`,
    ),
    // A registered repository's skill never syncs on its own: its repository's
    // pass checks it. In the database, so a host from before repositories,
    // whose daily pass and auto-approve read this column, cannot turn it on.
    check(
      "skill_git_sources_repository_sync_check",
      sql`${table.repositorySourceId} IS NULL OR NOT ${table.syncEnabled}`,
    ),
    check(
      "skill_git_sources_auto_approve_check",
      sql`${table.autoApprove} IN ('off', 'requested', 'on') AND (${table.autoApprove} = 'off') = (${table.autoApproveRequestedBy} IS NULL) AND (${table.autoApprove} = 'on') = (${table.autoApproveConsentedBy} IS NOT NULL) AND (${table.autoApprove} = 'on') = (${table.autoApproveGrantId} IS NOT NULL)`,
    ),
  ],
);

// A public GitHub repository a workspace registered for its skills.
// Registering is the approval: every SKILL.md directory in it is listed in
// `skill_repository_skills`, each switched off. A removed row stays, so
// registering the same repository again brings it back.
export const skillRepositories = pgTable(
  "skill_repositories",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    // `owner/name` when it was registered; the id is what is matched.
    repository: text().notNull(),
    // Its skills are named `<source>:<name>`. Taken once, kept through a
    // rename upstream and a removal: removed versions and pins hold it too.
    sourceName: text("source_name").notNull(),
    ref: text().notNull(),
    // 'installation': read with the installation of its App that covers it;
    // 'public': a public repository read with any installation of the App.
    access: text().notNull().default("public"),
    // The author App connection and the installation whose access reads it;
    // the installation need not cover the repository.
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    // The owning account when it was registered: a transfer changes it.
    ownerId: bigint("owner_id", { mode: "number" }).notNull(),
    // The license as GitHub named it at the last listing, an SPDX id.
    license: text(),
    // Raised by a removal, a restore and a ref change: a listing or a check
    // that read GitHub under another generation writes nothing.
    generation: bigint({ mode: "number" }).notNull().default(1),
    lastCommit: text("last_commit"),
    lastSync: jsonb("last_sync"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    // The listing's lease, as a skill's check holds its source row.
    checkingUntil: timestamp("checking_until", { withTimezone: true }),
    checkingToken: uuid("checking_token"),
    checkAgain: jsonb("check_again"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (table) => [
    uniqueIndex("skill_repositories_workspace_repository_uniq").on(
      table.workspaceId,
      table.repositoryId,
    ),
    uniqueIndex("skill_repositories_workspace_source_name_uniq").on(
      table.workspaceId,
      table.sourceName,
    ),
    check(
      "skill_repositories_source_name_check",
      sql`${table.sourceName} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`,
    ),
    check(
      "skill_repositories_access_check",
      sql`${table.access} IN ('public', 'installation')`,
    ),
    check(
      "skill_repositories_ids_check",
      sql`${table.installationId} > 0 AND ${table.repositoryId} > 0 AND ${table.ownerId} > 0 AND ${table.generation} > 0`,
    ),
    check(
      "skill_repositories_removed_check",
      sql`(${table.removedAt} IS NULL) = (${table.removedBy} IS NULL)`,
    ),
  ],
);

// A skill an agent created from now on starts with, by name: a skill has no
// row of its own, only its versions (extension_bundles).
export const skillDefaultInstalls = pgTable(
  "skill_default_installs",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** No foreign key: the row outlives the account. */
    setBy: uuid("set_by"),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "skill_default_installs_pk",
      columns: [table.workspaceId, table.name],
    }),
    check(
      "skill_default_installs_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
  ],
);

// One SKILL.md directory of a skill repository, as its last listing read it.
// The switch is off until an admin turns it on.
export const skillRepositorySkills = pgTable(
  "skill_repository_skills",
  {
    id: uuid().primaryKey(),
    skillRepositoryId: uuid("skill_repository_id")
      .notNull()
      .references(() => skillRepositories.id),
    // The directory; empty for the repository root.
    path: text().notNull(),
    // The SKILL.md frontmatter name; null when it could not be read. A
    // name is unique per workspace through the skill's source row, not here.
    name: text(),
    description: text(),
    license: text(),
    // The directory's git tree as the listing saw it, and as it was when its
    // content last passed the gate: a failed check is run again.
    treeSha: text("tree_sha").notNull(),
    passedTreeSha: text("passed_tree_sha"),
    fileCount: integer("file_count").notNull(),
    totalBytes: bigint("total_bytes", { mode: "number" }).notNull(),
    hasScripts: boolean("has_scripts").notNull(),
    // Why the listing check refuses it; empty when it does not.
    listingIssues: jsonb("listing_issues").notNull().default([]),
    // False once the directory is gone from the repository.
    present: boolean().notNull().default(true),
    enabled: boolean().notNull().default(false),
    enabledBy: uuid("enabled_by").references(() => users.id),
    enabledAt: timestamp("enabled_at", { withTimezone: true }),
    // New each time the switch is turned on: a check that read the switch
    // under another grant writes nothing.
    enableGrantId: uuid("enable_grant_id"),
    // The last check of the content since the switch was last turned on.
    lastGate: jsonb("last_gate"),
    notice: jsonb(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("skill_repository_skills_path_uniq").on(
      table.skillRepositoryId,
      table.path,
    ),
    check(
      "skill_repository_skills_name_check",
      sql`${table.name} IS NULL OR ${table.name} ~ '^[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
    check(
      "skill_repository_skills_enabled_check",
      sql`NOT ${table.enabled} OR ${table.enableGrantId} IS NOT NULL`,
    ),
  ],
);

// One counter for every variable write and grant write. A deleted and
// re-created variable never repeats a version, so an `If-Match` that was read
// before the delete cannot match the new row by accident.
export const envVariableVersionsSeq = pgSequence("env_variable_versions_seq");

// User variables a workspace (`agent_id` null) or one agent registers. A secret
// keeps its value in `secret_values`, never here; its columns exist so the
// secret path adds no migration.
export const envVariables = pgTable(
  "env_variables",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id"),
    name: text().notNull(),
    kind: text().notNull(),
    value: text(),
    engineDelivery: boolean("engine_delivery").notNull().default(false),
    allowAutomation: boolean("allow_automation").notNull().default(false),
    grantAll: boolean("grant_all").notNull().default(false),
    version: bigint({ mode: "number" })
      .notNull()
      .default(sql`nextval('env_variable_versions_seq')`),
    grantVersion: bigint("grant_version", { mode: "number" })
      .notNull()
      .default(sql`nextval('env_variable_versions_seq')`),
    /** No foreign key: the row outlives the account. */
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** A deleted variable keeps its row without its value. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    foreignKey({
      name: "env_variables_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // The grant rows' composite key: a grant cannot name a variable of
    // another workspace.
    unique("env_variables_workspace_id_uniq").on(table.workspaceId, table.id),
    uniqueIndex("env_variables_workspace_name_uniq")
      .on(table.workspaceId, table.name)
      .where(sql`${table.agentId} IS NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex("env_variables_agent_name_uniq")
      .on(table.workspaceId, table.agentId, table.name)
      .where(sql`${table.agentId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    check(
      "env_variables_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    check(
      "env_variables_name_check",
      sql`${table.name} ~ ${sql.raw(`'${ENV_VARIABLE_NAME_PATTERN}'`)}`,
    ),
    check(
      "env_variables_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(ENV_VARIABLE_KIND_VALUES))})`,
    ),
    // A plain value lives here; a secret's never does. A deleted one has none.
    check(
      "env_variables_value_check",
      sql`(${table.deletedAt} IS NOT NULL OR (${table.kind} = 'plain') = (${table.value} IS NOT NULL)) AND (${table.value} IS NULL OR octet_length(${table.value}) <= ${sql.raw(String(ENV_VARIABLE_VALUE_MAX_BYTES))})`,
    ),
    check(
      "env_variables_engine_delivery_check",
      sql`NOT ${table.engineDelivery} OR ${table.kind} = 'secret'`,
    ),
    check(
      "env_variables_allow_automation_check",
      sql`NOT ${table.allowAutomation} OR (${table.kind} = 'secret' AND ${table.agentId} IS NOT NULL)`,
    ),
    check(
      "env_variables_grant_all_check",
      sql`NOT ${table.grantAll} OR (${table.kind} = 'plain' AND ${table.agentId} IS NULL)`,
    ),
  ],
);

// The agents a workspace-level variable is granted to. Without a row (and
// without `grant_all`) no agent receives the value.
export const envVariableGrants = pgTable(
  "env_variable_grants",
  {
    workspaceId: uuid("workspace_id").notNull(),
    variableId: uuid("variable_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    /** Secrets only: the agent's unattended sessions may receive the value. */
    allowAutomation: boolean("allow_automation").notNull().default(false),
    /** No foreign key: the row outlives the account. */
    grantedBy: uuid("granted_by"),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.variableId, table.agentId] }),
    foreignKey({
      name: "env_variable_grants_variable_fk",
      columns: [table.workspaceId, table.variableId],
      foreignColumns: [envVariables.workspaceId, envVariables.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "env_variable_grants_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
  ],
);

export const extensionAttachments = pgTable(
  "extension_attachments",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    scope: text().notNull(),
    agentId: uuid("agent_id"),
    // Null when the row follows the skill's current version.
    bundleId: uuid("bundle_id").references(() => extensionBundles.id),
    follows: boolean().notNull().default(false),
    // Pinned, before a manager's approval was asked of a repository's
    // version, to one its gate approved alone: that pin keeps it in use.
    pinnedBeforeApproval: boolean("pinned_before_approval")
      .notNull()
      .default(false),
    name: text().notNull(),
    mode: text().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "extension_attachments_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    uniqueIndex("extension_attachments_workspace_name_idx")
      .on(table.workspaceId, table.name)
      .where(sql`${table.scope} = 'workspace'`),
    uniqueIndex("extension_attachments_agent_name_idx")
      .on(table.agentId, table.name)
      .where(sql`${table.scope} = 'agent'`),
    check(
      "extension_attachments_scope_check",
      sql`${table.scope} IN ('workspace', 'agent') AND (${table.scope} = 'agent') = (${table.agentId} IS NOT NULL)`,
    ),
    check(
      "extension_attachments_mode_check",
      sql`${table.mode} IN ('required', 'forbidden')`,
    ),
    check(
      "extension_attachments_follows_check",
      sql`(${table.bundleId} IS NULL) = ${table.follows} AND (NOT ${table.follows} OR ${table.mode} <> 'forbidden')`,
    ),
    check(
      "extension_attachments_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
  ],
);

export const agentActivationEvents = pgTable(
  "agent_activation_events",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id")
      .notNull()
      .references((): AnyPgColumn => agents.id),
    kind: text().notNull(),
    releaseId: text("release_id")
      .notNull()
      .references(() => agentReleases.id),
    previousReleaseId: text("previous_release_id").references(
      () => agentReleases.id,
    ),
    activationRevision: integer("activation_revision"),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    actor: jsonb(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("agent_activation_events_agent_idx").on(
      table.agentId,
      table.createdAt,
    ),
    check(
      "agent_activation_events_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(AGENT_ACTIVATION_EVENT_KINDS))})`,
    ),
    check(
      "agent_activation_events_revision_check",
      sql`(${table.kind} = 'activated') = (${table.activationRevision} IS NOT NULL)`,
    ),
  ],
);

// What a workspace counts as an achievement. Categories group rules; a type is what a rule counts.
export const achievementCategories = pgTable(
  "achievement_categories",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    position: integer().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id),
  },
  (table) => [
    uniqueIndex("achievement_categories_live_name_uniq")
      .on(table.workspaceId, table.name)
      .where(sql`${table.archivedAt} IS NULL`),
    check(
      "achievement_categories_name_check",
      sql`char_length(${table.name}) BETWEEN 1 AND 32`,
    ),
    check("achievement_categories_position_check", sql`${table.position} >= 0`),
    check(
      "achievement_categories_archived_check",
      sql`(${table.archivedAt} IS NULL) = (${table.archivedBy} IS NULL)`,
    ),
  ],
);

export const achievementTypes = pgTable(
  "achievement_types",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    key: text().notNull(),
    name: text().notNull(),
    evidenceKind: text("evidence_kind").notNull(),
    builtin: boolean().notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id),
  },
  (table) => [
    unique("achievement_types_key_uniq").on(table.workspaceId, table.key),
    check(
      "achievement_types_key_check",
      sql`${table.key} ~ '^[a-z][a-z0-9_]{1,40}$'`,
    ),
    check(
      "achievement_types_name_check",
      sql`char_length(${table.name}) BETWEEN 1 AND 40`,
    ),
    check(
      "achievement_types_evidence_kind_check",
      sql`${table.evidenceKind} IN (${sql.raw(sqlList(ACHIEVEMENT_EVIDENCE_KIND_VALUES))})`,
    ),
    // Built-in types come from the platform, not from a person.
    check(
      "achievement_types_builtin_check",
      sql`${table.builtin} = (${table.createdBy} IS NULL)`,
    ),
    check(
      "achievement_types_archived_check",
      sql`(${table.archivedAt} IS NULL) = (${table.archivedBy} IS NULL) AND (NOT ${table.builtin} OR ${table.archivedAt} IS NULL)`,
    ),
  ],
);

// A row never changes but `superseded_by` and its disable; an edit is the
// family's next version. `superseded_by` has no foreign key: it is set
// before the next version exists, so the old version leaves the type-in-use
// index before the new one enters it.
export const achievementRules = pgTable(
  "achievement_rules",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    familyId: uuid("family_id").notNull(),
    version: integer().notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => achievementCategories.id),
    title: text().notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => achievementTypes.id),
    definition: text().notNull(),
    judge: text().notNull(),
    agentIds: uuid("agent_ids").array(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    supersededBy: uuid("superseded_by"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledBy: uuid("disabled_by").references(() => users.id),
  },
  (table) => [
    unique("achievement_rules_family_version_uniq").on(
      table.familyId,
      table.version,
    ),
    // One rule in use per type, so a type's achievements share one definition.
    uniqueIndex("achievement_rules_type_in_use_uniq")
      .on(table.typeId)
      .where(
        sql`${table.supersededBy} IS NULL AND ${table.disabledAt} IS NULL`,
      ),
    index("achievement_rules_workspace_idx").on(table.workspaceId),
    check("achievement_rules_version_check", sql`${table.version} >= 1`),
    check(
      "achievement_rules_title_check",
      sql`char_length(${table.title}) BETWEEN 1 AND 80`,
    ),
    check(
      "achievement_rules_definition_check",
      sql`char_length(${table.definition}) BETWEEN 1 AND 2000`,
    ),
    check(
      "achievement_rules_judge_check",
      sql`${table.judge} IN (${sql.raw(sqlList(ACHIEVEMENT_RULE_JUDGE_VALUES))})`,
    ),
    check(
      "achievement_rules_disabled_check",
      sql`(${table.disabledAt} IS NULL) = (${table.disabledBy} IS NULL)`,
    ),
  ],
);

// One judgment of a session's evidence against the workspace's rules. A session has at most one queued; another
// trigger moves its `next_attempt_at`, so the judge picks it once triggers
// have stopped for a while.
export const achievementJudgments = pgTable(
  "achievement_judgments",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    trigger: text().notNull(),
    status: text().notNull(),
    rules: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    evidenceIds: text("evidence_ids").array().notNull().default(sql`'{}'`),
    inputDigest: text("input_digest"),
    backend: text(),
    connectionId: text("connection_id"),
    calls: integer().notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    /** The workspace threshold the luna pairs were asked against. */
    threshold: doublePrecision(),
    errorCode: text("error_code"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", {
      withTimezone: true,
    }).notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** sha256 of the judgment's egress token; good while the lease holds. */
    tokenHash: bytea("token_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "achievement_judgments_session_fk",
      columns: [table.sessionId, table.ownerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }),
    uniqueIndex("achievement_judgments_pending_uniq")
      .on(table.sessionId)
      .where(
        sql`${table.status} IN (${sqlLiterals(PENDING_ACHIEVEMENT_JUDGMENT_STATUSES)})`,
      ),
    index("achievement_judgments_pending_due_idx")
      .on(table.nextAttemptAt)
      .where(
        sql`${table.status} IN (${sqlLiterals(UNFINISHED_ACHIEVEMENT_JUDGMENT_STATUSES)})`,
      ),
    uniqueIndex("achievement_judgments_token_uniq")
      .on(table.tokenHash)
      .where(sql`${table.tokenHash} IS NOT NULL`),
    index("achievement_judgments_session_idx").on(
      table.sessionId,
      table.createdAt,
    ),
    check(
      "achievement_judgments_trigger_check",
      sql`${table.trigger} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGMENT_TRIGGER_VALUES))})`,
    ),
    check(
      "achievement_judgments_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGMENT_STATUS_VALUES))})`,
    ),
    check(
      "achievement_judgments_backend_check",
      sql`${table.backend} IS NULL OR ${table.backend} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGE_BACKEND_VALUES))})`,
    ),
    check(
      "achievement_judgments_error_code_check",
      sql`${table.errorCode} IS NULL OR ${table.errorCode} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGMENT_ERROR_VALUES))})`,
    ),
    check(
      "achievement_judgments_cost_check",
      sql`${table.calls} >= 0 AND ${table.inputTokens} >= 0 AND ${table.costUsd} >= 0 AND ${table.attempts} >= 0`,
    ),
    check(
      "achievement_judgments_threshold_check",
      sql`${table.threshold} IS NULL OR ${table.threshold} BETWEEN 0 AND 1`,
    ),
    check(
      "achievement_judgments_lease_check",
      sql`(${table.leaseToken} IS NULL) = (${table.leaseExpiresAt} IS NULL)`,
    ),
  ],
);

// One call a judgment made through the judgment route, as the proxy
// reported it: what the judgment's totals and the workspace's daily spend
// add up, once per exchange however often the report is retried.
export const achievementJudgmentUsage = pgTable(
  "achievement_judgment_usage",
  {
    exchangeId: text("exchange_id").primaryKey(),
    judgmentId: uuid("judgment_id")
      .notNull()
      .references(() => achievementJudgments.id),
    workspaceId: uuid("workspace_id").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    // Rounded up to the micro-dollar, as the judgment's total adds it.
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("achievement_judgment_usage_workspace_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "achievement_judgment_usage_amounts_check",
      sql`${table.inputTokens} >= 0 AND ${table.costUsd} >= 0`,
    ),
  ],
);

// What a rule counted. Only the judge writes a row; a person only confirms
// or rejects one, and a row a person decided is never judged again.
export const sessionAchievements = pgTable(
  "session_achievements",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    agentId: uuid("agent_id"),
    agentReleaseId: text("agent_release_id"),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => achievementRules.id),
    ruleFamilyId: uuid("rule_family_id").notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => achievementTypes.id),
    title: text().notNull(),
    link: text().notNull(),
    evidenceKind: text("evidence_kind").notNull(),
    // A session_outcomes id, or an out/ path; null for the conversation.
    evidenceId: text("evidence_id"),
    payload: jsonb().$type<Record<string, unknown>>(),
    judge: text().notNull(),
    probability: doublePrecision(),
    judgmentId: uuid("judgment_id")
      .notNull()
      .references(() => achievementJudgments.id),
    reviewState: text("review_state").notNull(),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersededBy: uuid("superseded_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "session_achievements_session_fk",
      columns: [table.sessionId, table.ownerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }),
    // An out/ path names a file of one session only.
    uniqueIndex("session_achievements_evidence_uniq")
      .on(table.ruleFamilyId, table.sessionId, table.evidenceId)
      .where(
        sql`${table.evidenceId} IS NOT NULL AND ${table.supersededAt} IS NULL`,
      ),
    uniqueIndex("session_achievements_conversation_uniq")
      .on(table.ruleFamilyId, table.sessionId)
      .where(
        sql`${table.evidenceId} IS NULL AND ${table.supersededAt} IS NULL`,
      ),
    index("session_achievements_session_idx").on(table.sessionId),
    check(
      "session_achievements_evidence_kind_check",
      sql`${table.evidenceKind} IN (${sql.raw(sqlList(ACHIEVEMENT_EVIDENCE_KIND_VALUES))})`,
    ),
    check(
      "session_achievements_evidence_id_check",
      sql`(${table.evidenceId} IS NULL) = (${table.evidenceKind} = 'conversation')`,
    ),
    check(
      "session_achievements_judge_check",
      sql`${table.judge} IN (${sql.raw(sqlList(ACHIEVEMENT_RULE_JUDGE_VALUES))})`,
    ),
    check(
      "session_achievements_probability_check",
      sql`(${table.probability} IS NULL) = (${table.judge} = 'always') AND (${table.probability} IS NULL OR ${table.probability} BETWEEN 0 AND 1)`,
    ),
    check(
      "session_achievements_review_state_check",
      sql`${table.reviewState} IN (${sql.raw(sqlList(ACHIEVEMENT_REVIEW_STATE_VALUES))})`,
    ),
    // Evidence an agent wrote counts only once a person confirms it.
    check(
      "session_achievements_auto_check",
      sql`${table.reviewState} <> 'auto' OR ${table.evidenceKind} IN (${sqlLiterals(AUTO_REVIEWED_EVIDENCE_KIND_VALUES)})`,
    ),
    check(
      "session_achievements_reviewed_check",
      sql`(${table.reviewedBy} IS NULL) = (${table.reviewedAt} IS NULL)`,
    ),
  ],
);

/** A value in `secret_values`, under the row's own `<kind>:<id>`. */
export type SettingsCredentialSource = "stored";
export type SettingsOrigin = "import" | "console";
/** `github_app_explicit` names its own App, key and installation. */
export type CatalogRepositoryAuthKind =
  | "github_app"
  | "none"
  | "basic"
  | "bearer"
  | "github_app_explicit";

/**
 * The catalog's repositories. `github_app` rows use the console's GitHub
 * App: seeded or console rows from before, and rows an agent's pick
 * resolved. The other kinds hold their own credential. A row is never deleted, so a
 * catalog id never comes back meaning another repository.
 */
export const catalogRepositories = pgTable(
  "catalog_repositories",
  {
    id: text().primaryKey(),
    githubRepositoryId: bigint("github_repository_id", { mode: "number" }),
    // For a kind other than github_app, the URL's last two path segments,
    // or empty: only github_app rows are looked up by name.
    owner: text().notNull(),
    name: text().notNull(),
    url: text().notNull(),
    branch: text().notNull(),
    authKind: text("auth_kind")
      .$type<CatalogRepositoryAuthKind>()
      .notNull()
      .default("github_app"),
    auth: jsonb().$type<Record<string, unknown>>(),
    credentialSource:
      text("credential_source").$type<SettingsCredentialSource>(),
    // The env or Secrets Manager reference this row named before its
    // credential moved to a stored value, for a rollback to put back.
    carriedAuth: jsonb("carried_auth").$type<Record<string, unknown>>(),
    // The repository binding before and after that move rewrote the push
    // requests and worker credentials that held it, for a rollback to undo.
    // While it is set, those tables' insert triggers write `to` for `from`.
    carriedBinding: jsonb("carried_binding").$type<{
      from: string;
      to: string;
    }>(),
    appRole: text("app_role").notNull().default("author"),
    source: text().notNull(),
    version: integer().notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (table) => [
    uniqueIndex("catalog_repositories_github_id_key")
      .on(table.githubRepositoryId)
      .where(sql`${table.removedAt} IS NULL`),
    uniqueIndex("catalog_repositories_full_name_key")
      .on(sql`lower(${table.owner})`, sql`lower(${table.name})`)
      .where(
        sql`${table.removedAt} IS NULL AND ${table.authKind} = 'github_app'`,
      ),
    check(
      "catalog_repositories_source_check",
      sql`${table.source} IN ('seed', 'console', 'selection', 'import')`,
    ),
    check(
      "catalog_repositories_app_role_check",
      sql`${table.appRole} = 'author'`,
    ),
    check("catalog_repositories_version_check", sql`${table.version} >= 1`),
    check(
      "catalog_repositories_console_id_check",
      sql`${table.authKind} <> 'github_app' OR ${table.source} = 'seed' OR ${table.githubRepositoryId} IS NOT NULL`,
    ),
    check(
      "catalog_repositories_auth_kind_check",
      sql`${table.authKind} IN ('github_app', 'none', 'basic', 'bearer', 'github_app_explicit')`,
    ),
    check(
      "catalog_repositories_credential_check",
      sql`CASE ${table.authKind}
        WHEN 'github_app' THEN ${table.auth} IS NULL AND ${table.credentialSource} IS NULL
        WHEN 'none' THEN ${table.auth} IS NULL AND ${table.credentialSource} IS NULL
        ELSE ${table.credentialSource} = 'stored' AND COALESCE(${table.auth} ? 'stored' AND NOT ${table.auth} ?| array['value_env', 'secret_id'], false)
      END`,
    ),
  ],
);

/**
 * LLM provider connections a ceiling runs against. A row never changes what it points
 * at: another endpoint, kind, billing or credential source is a new id.
 * Disabling is the only way to stop one.
 */
export const providerConnections = pgTable(
  "provider_connections",
  {
    id: text().primaryKey(),
    definition: jsonb().$type<Record<string, unknown>>().notNull(),
    credentialSource: text("credential_source")
      .$type<SettingsCredentialSource>()
      .notNull(),
    origin: text().$type<SettingsOrigin>().notNull(),
    /**
     * The `auth` an older release's console replaced when it moved the row
     * from an env or Secrets Manager reference to a stored value. Nothing
     * reads it now; kept for a rollback to that release.
     */
    replacesAuth: jsonb("replaces_auth").$type<Record<string, unknown>>(),
    /**
     * The `auth` an env or Secrets Manager reference gave this row before
     * its credential moved to a stored value, on this table and the
     * repository and MCP tables alike. Only for putting the row back after
     * a rollback: nothing else reads it.
     */
    carriedAuth: jsonb("carried_auth").$type<Record<string, unknown>>(),
    /**
     * The models an agent may name on this connection, and their families
     * for a retired model's successor. Beside `definition`, never in it: this
     * list changes over a connection's life where the definition does not.
     */
    models: jsonb().$type<string[]>().notNull().default([]),
    modelFamilies: jsonb("model_families").$type<Record<string, unknown>>(),
    /**
     * Unused: the operator's old judgement of the engine's auto mode
     * classifier over this connection. Nothing reads or writes it any more;
     * kept so no migration drops data.
     */
    autoMode: text("auto_mode")
      .$type<"supported" | "unsupported" | "unknown">()
      .notNull()
      .default("unknown"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledBy: uuid("disabled_by").references(() => users.id),
    /**
     * An `openai_decisions` row's: since when the installation has had a
     * decision model without a break. Achievement judging reads only
     * evidence from then on (the earliest across the enabled rows). Set by
     * a trigger (0291) as the row is created or enabled again: the earliest
     * of the other enabled rows, or now when there are none, so a gap with
     * no decision model starts the window over.
     */
    judgingSince: timestamp("judging_since", { withTimezone: true }),
    /**
     * What the endpoint resolved to when the row was registered, or
     * `private` carried over from the operator's private allowlist. Null on
     * a row from before and on an imported one: the egress proxy's own lists
     * then decide, as they did. Set once, like the definition.
     */
    network: text().$type<"public" | "private">(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "provider_connections_auto_mode_check",
      sql`${table.autoMode} IN ('supported', 'unsupported', 'unknown')`,
    ),
    check(
      "provider_connections_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
    // The credential is a stored value, never a reference to one held
    // elsewhere; a console row also has it from its first commit (0288's
    // constraint trigger).
    check(
      "provider_connections_credential_source_check",
      sql`${table.credentialSource} = 'stored' AND COALESCE(${table.definition}->'auth' ? 'stored' AND NOT ${table.definition}->'auth' ?| array['value_env', 'secret_id'], false)`,
    ),
    check(
      "provider_connections_origin_check",
      sql`${table.origin} IN ('import', 'console')`,
    ),
  ],
);

/**
 * The installation catalog MCP servers as their rows were deleted: no
 * value, only what an old release's checkpoint fingerprint and credential
 * names need (design correction 2). Read to restore and to leave out a
 * retired server's reference; never shown.
 */
export const retiredCatalogMcp = pgTable("retired_catalog_mcp", {
  name: text().primaryKey(),
  url: text().notNull(),
  credentialRef: text("credential_ref").notNull(),
  retiredAt: timestamp("retired_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Each agent's catalog MCP selection (`agent_mcp_settings`) as it was
 * deleted, values only. Nothing reads it.
 */
export const retiredAgentMcpSettings = pgTable("retired_agent_mcp_settings", {
  agentId: uuid("agent_id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  server: text(),
  allowedTools: jsonb("allowed_tools").$type<string[]>().notNull(),
  /** `updated_by` was null: a row copied from a release, not a person's. */
  copied: boolean().notNull(),
  retiredAt: timestamp("retired_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * One row per request refused at once because no one may answer it where it
 * was asked. Its notice to the people went out with the row, so the same
 * request registered again tells no one twice.
 */
export const noApproverNotices = pgTable(
  "no_approver_notices",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    requestId: text("request_id").notNull(),
    notedAt: timestamp("noted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.requestId] })],
);

/**
 * The sessions whose event stream says their retired catalog server was left
 * out: one row, so a claim again records the line no second time.
 */
export const retiredCatalogMcpNotices = pgTable("retired_catalog_mcp_notices", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => sessions.id),
  server: text().notNull(),
  notedAt: timestamp("noted_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row whose `generation` rises with every write to the installation's
 * settings (a trigger on each settings table). A replica that read an older
 * generation than a claim sees may not know a row the session was made
 * with, so it leaves the session for a newer read instead of failing it.
 */
export const settingsGeneration = pgTable(
  "settings_generation",
  {
    id: integer().primaryKey().default(1),
    generation: bigint({ mode: "number" }).notNull().default(0),
    // When migrate's automatic seed decided, once: it seeded an empty
    // installation, or found one that already held settings. It never runs
    // again after, so the console owns what is there.
    seedDecidedAt: timestamp("seed_decided_at", { withTimezone: true }),
  },
  (table) => [check("settings_generation_single_check", sql`${table.id} = 1`)],
);

// The commit attribution each claim of a session asked for (author, the
// starter's co-author, the Agent-Session value), one row per distinct bundle.
// A push passes a commit that matches any bundle of its session, so a GitHub
// link or authoring App that changed mid-session does not fail the commits
// made before. Only added to; no code before this table reads it.
export const sessionCommitAttributions = pgTable(
  "session_commit_attributions",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    // sha256 of the bundle's canonical JSON; the dedupe key.
    digest: text().notNull(),
    authorName: text("author_name").notNull(),
    authorEmail: text("author_email").notNull(),
    coAuthorName: text("co_author_name"),
    coAuthorEmail: text("co_author_email"),
    agentSession: text("agent_session"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "session_commit_attributions_pk",
      columns: [table.sessionId, table.digest],
    }),
    check(
      "session_commit_attributions_co_author_check",
      sql`(${table.coAuthorName} IS NULL) = (${table.coAuthorEmail} IS NULL)`,
    ),
  ],
);

const SHA256_HEX_SQL = sql.raw(`'^[0-9a-f]{64}$'`);

// Agent memory: a document is one file of an agent's memory folder
// (`scope = 'agent'`, `path`), its revisions the file's history. The other
// scopes, the lineage columns and the candidate tables below are from an
// earlier design and are not written.
export const memoryDocuments = pgTable(
  "memory_documents",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    scope: text().notNull(),
    sessionId: uuid("session_id"),
    // The session's owner_id, so the FK below can use the session's
    // (id, owner_id, workspace_id) key and pin the session to this workspace.
    sessionOwnerId: text("session_owner_id"),
    subjectUserId: uuid("subject_user_id").references(() => users.id),
    agentId: uuid("agent_id"),
    // Relative to the agent's memory folder (`memoryPathSchema`).
    path: text(),
    state: text().notNull(),
    currentRevision: integer("current_revision"),
    // Every document this one derives from through `memory_derivations`,
    // roots included, filled when the lineage is made: a tombstone anywhere
    // up the line hides this document with one condition.
    ancestorIds: uuid("ancestor_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    personalSubjects: uuid("personal_subjects")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("memory_documents_workspace_id_key").on(table.workspaceId, table.id),
    // Session memory follows its session's retention. With MATCH SIMPLE a
    // NULL owner would skip this check, so the session check below pairs it.
    foreignKey({
      name: "memory_documents_session_fk",
      columns: [table.sessionId, table.sessionOwnerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }).onDelete("cascade"),
    check(
      "memory_documents_session_check",
      sql`(${table.sessionId} IS NULL) = (${table.sessionOwnerId} IS NULL)`,
    ),
    foreignKey({
      name: "memory_documents_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "memory_documents_current_revision_fk",
      columns: [table.id, table.currentRevision],
      foreignColumns: [memoryRevisions.documentId, memoryRevisions.revision],
    }),
    check(
      "memory_documents_scope_check",
      sql`${table.scope} IN (${sqlLiterals(MEMORY_SCOPE_VALUES)})`,
    ),
    check(
      "memory_documents_state_check",
      sql`${table.state} IN (${sqlLiterals(MEMORY_STATE_VALUES)})`,
    ),
    check(
      "memory_documents_scope_key_check",
      sql`CASE ${table.scope}
        WHEN 'session' THEN ${table.sessionId} IS NOT NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NULL
        WHEN 'personal' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NOT NULL AND ${table.agentId} IS NULL
        WHEN 'agent' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NOT NULL
        WHEN 'workspace' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NULL
        ELSE false END`,
    ),
    check(
      "memory_documents_active_revision_check",
      sql`${table.state} <> 'active' OR ${table.currentRevision} IS NOT NULL`,
    ),
    check(
      "memory_documents_path_check",
      sql`(${table.path} IS NULL) = (${table.scope} <> 'agent') AND (${table.path} IS NULL OR (char_length(${table.path}) <= ${sql.raw(String(MEMORY_TITLE_MAX_LENGTH))} AND ${table.path} ~ ${sql.raw(`'^[^/\\\\]+(/[^/\\\\]+){0,${MEMORY_PATH_MAX_DEPTH - 1}}$'`)} AND ${table.path} ~ '\\.md$' AND ${table.path} !~ '(^|/)\\.\\.?(/|$)'))`,
    ),
    uniqueIndex("memory_documents_agent_path_uniq")
      .on(table.workspaceId, table.agentId, table.path)
      .where(sql`${table.path} IS NOT NULL`),
    check(
      "memory_documents_arrays_check",
      sql`${oneDimensional(table.ancestorIds)} AND ${oneDimensional(table.personalSubjects)} AND NOT (${table.id} = ANY(${table.ancestorIds}))`,
    ),
  ],
);

// Immutable once written (trigger `memory_revisions_immutable`): an edit is
// the next revision. Only the scan result and the adoption time are filled
// in later, and an earlier revision's text is erased once (`erased_at/by`).
export const memoryRevisions = pgTable(
  "memory_revisions",
  {
    documentId: uuid("document_id")
      .notNull()
      .references((): AnyPgColumn => memoryDocuments.id, {
        onDelete: "cascade",
      }),
    revision: integer().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    bodySha256: text("body_sha256").notNull(),
    scanStatus: text("scan_status").notNull().default("unscanned"),
    // Null when a model wrote it from a session run.
    authorUserId: uuid("author_user_id").references(() => users.id),
    authorSessionId: uuid("author_session_id"),
    // The turn whose harvest wrote it. A record, not a key, like the session.
    authorTurnId: bigint("author_turn_id", { mode: "number" }),
    // Written by Werft itself, as when a deleted source takes lines out of
    // the index file; it then names no person, session or turn.
    authorSystem: boolean("author_system").notNull().default(false),
    // What the content came from (`StoredSourceSet`): the writing turn's
    // sources and the file's earlier ones, or, for a revert, the reverted-to
    // revision's. Null for none.
    sources: jsonb().$type<StoredSourceSet>(),
    // The earlier revision of this file a person reverted to.
    revertedTo: integer("reverted_to"),
    // The lines its harvest could not merge, as its worker was answered: a
    // worker that lost the answer asks again and is answered the same, from
    // `memory_harvest_answers` and this. Null for none.
    unmerged: jsonb().$type<string[]>(),
    erasedAt: timestamp("erased_at", { withTimezone: true }),
    erasedBy: uuid("erased_by").references(() => users.id),
    adoptedAt: timestamp("adopted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_revisions_pk",
      columns: [table.documentId, table.revision],
    }),
    check("memory_revisions_revision_check", sql`${table.revision} >= 1`),
    check(
      "memory_revisions_title_check",
      sql`char_length(${table.title}) BETWEEN 1 AND ${sql.raw(String(MEMORY_TITLE_MAX_LENGTH))}`,
    ),
    check(
      "memory_revisions_body_check",
      sql`octet_length(${table.body}) BETWEEN 1 AND ${sql.raw(String(MEMORY_BODY_MAX_BYTES))} OR (${table.erasedAt} IS NOT NULL AND ${table.body} = '')`,
    ),
    check(
      "memory_revisions_erased_check",
      sql`(${table.erasedAt} IS NULL) = (${table.erasedBy} IS NULL) AND (${table.erasedAt} IS NULL OR (${table.body} = '' AND ${table.unmerged} IS NULL))`,
    ),
    check(
      "memory_revisions_body_sha256_check",
      sql`${table.bodySha256} ~ ${SHA256_HEX_SQL}`,
    ),
    check(
      "memory_revisions_scan_status_check",
      sql`${table.scanStatus} IN (${sqlLiterals(MEMORY_SCAN_STATUS_VALUES)})`,
    ),
    check(
      "memory_revisions_author_check",
      sql`CASE WHEN ${table.authorSystem} THEN ${table.authorUserId} IS NULL AND ${table.authorSessionId} IS NULL AND ${table.authorTurnId} IS NULL ELSE (${table.authorUserId} IS NOT NULL OR ${table.authorSessionId} IS NOT NULL) AND (${table.authorTurnId} IS NULL OR ${table.authorSessionId} IS NOT NULL) END`,
    ),
    foreignKey({
      name: "memory_revisions_reverted_to_fk",
      columns: [table.documentId, table.revertedTo],
      foreignColumns: [table.documentId, table.revision],
    }),
    check(
      "memory_revisions_reverted_to_check",
      sql`${table.revertedTo} < ${table.revision}`,
    ),
    // Which revisions a delete mark's place is in.
    index("memory_revisions_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
  ],
);

// `derives_from_id`: a summary, translation, redaction or promotion keeps its
// line back to what it was made from. Both ends are in one workspace.
export const memoryDerivations = pgTable(
  "memory_derivations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    documentId: uuid("document_id").notNull(),
    derivesFromId: uuid("derives_from_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_derivations_pk",
      columns: [table.documentId, table.derivesFromId],
    }),
    foreignKey({
      name: "memory_derivations_document_fk",
      columns: [table.workspaceId, table.documentId],
      foreignColumns: [memoryDocuments.workspaceId, memoryDocuments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "memory_derivations_derives_from_fk",
      columns: [table.workspaceId, table.derivesFromId],
      foreignColumns: [memoryDocuments.workspaceId, memoryDocuments.id],
    }).onDelete("cascade"),
    check(
      "memory_derivations_not_self_check",
      sql`${table.documentId} <> ${table.derivesFromId}`,
    ),
    index("memory_derivations_derives_from_idx").on(table.derivesFromId),
  ],
);

// Committed with the deletion. From then on the per-operation filters hide
// the document and every document whose `ancestor_ids` names it.
export const memoryTombstones = pgTable(
  "memory_tombstones",
  {
    documentId: uuid("document_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    kind: text().notNull(),
    deletedBy: uuid("deleted_by").references(() => users.id),
    deletedAt: timestamp("deleted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "memory_tombstones_document_fk",
      columns: [table.workspaceId, table.documentId],
      foreignColumns: [memoryDocuments.workspaceId, memoryDocuments.id],
    }).onDelete("cascade"),
    check(
      "memory_tombstones_kind_check",
      sql`${table.kind} IN (${sqlLiterals(MEMORY_TOMBSTONE_KIND_VALUES)})`,
    ),
  ],
);

// What a `candidate` document waits on. Its source's owner releases it
// (agrees it may reach the target scope) first, then every person in the
// document's `personal_subjects` does, before anyone may adopt it. The source
// columns are a record, not a key, so they outlive the source.
export const memoryCandidates = pgTable(
  "memory_candidates",
  {
    documentId: uuid("document_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceSessionId: uuid("source_session_id"),
    sourceDocumentId: uuid("source_document_id"),
    sourceRevision: integer("source_revision"),
    releaserUserId: uuid("releaser_user_id")
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "memory_candidates_document_fk",
      columns: [table.workspaceId, table.documentId],
      foreignColumns: [memoryDocuments.workspaceId, memoryDocuments.id],
    }).onDelete("cascade"),
    check(
      "memory_candidates_source_check",
      sql`(${table.sourceSessionId} IS NULL OR ${table.sourceDocumentId} IS NULL) AND (${table.sourceDocumentId} IS NULL) = (${table.sourceRevision} IS NULL)`,
    ),
  ],
);

// One person's release of a candidate: the source's owner, or someone whose
// personal memory reached it. Each names the exact body they released.
export const memoryCandidateReleases = pgTable(
  "memory_candidate_releases",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => memoryCandidates.documentId, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    releasedBodySha256: text("released_body_sha256").notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_candidate_releases_pk",
      columns: [table.documentId, table.userId],
    }),
    check(
      "memory_candidate_releases_sha256_check",
      sql`${table.releasedBodySha256} ~ ${SHA256_HEX_SQL}`,
    ),
  ],
);

// Written in the adoption transaction: who released which body from where,
// and who adopted it into which revision.
export const memoryPromotions = pgTable(
  "memory_promotions",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    targetDocumentId: uuid("target_document_id").notNull(),
    targetRevision: integer("target_revision").notNull(),
    targetScope: text("target_scope").notNull(),
    sourceSessionId: uuid("source_session_id"),
    sourceDocumentId: uuid("source_document_id"),
    sourceRevision: integer("source_revision"),
    sourceBodySha256: text("source_body_sha256"),
    releasedBodySha256: text("released_body_sha256").notNull(),
    releasedBy: uuid("released_by")
      .notNull()
      .references(() => users.id),
    releasedAt: timestamp("released_at", { withTimezone: true }).notNull(),
    adoptedBy: uuid("adopted_by")
      .notNull()
      .references(() => users.id),
    adoptedAt: timestamp("adopted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "memory_promotions_target_document_fk",
      columns: [table.workspaceId, table.targetDocumentId],
      foreignColumns: [memoryDocuments.workspaceId, memoryDocuments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "memory_promotions_target_revision_fk",
      columns: [table.targetDocumentId, table.targetRevision],
      foreignColumns: [memoryRevisions.documentId, memoryRevisions.revision],
    }).onDelete("cascade"),
    check(
      "memory_promotions_target_scope_check",
      sql`${table.targetScope} IN (${sqlLiterals(MEMORY_SCOPE_VALUES.filter((scope) => scope !== "session"))})`,
    ),
    check(
      "memory_promotions_source_check",
      sql`(${table.sourceSessionId} IS NULL OR ${table.sourceDocumentId} IS NULL) AND (${table.sourceDocumentId} IS NULL) = (${table.sourceRevision} IS NULL) AND (${table.sourceDocumentId} IS NULL) = (${table.sourceBodySha256} IS NULL)`,
    ),
    check(
      "memory_promotions_sha256_check",
      sql`${table.releasedBodySha256} ~ ${SHA256_HEX_SQL} AND (${table.sourceBodySha256} IS NULL OR ${table.sourceBodySha256} ~ ${SHA256_HEX_SQL})`,
    ),
    index("memory_promotions_target_idx").on(table.targetDocumentId),
  ],
);

// Which revision of each file an attempt's memory folder was mounted with.
// The file columns are a record, not a key: a mount outlives its file, so a
// later turn of the attempt can be told which paths to drop.
export const memoryMounts = pgTable(
  "memory_mounts",
  {
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").notNull(),
    revision: integer().notNull(),
    path: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_mounts_pk",
      columns: [table.attemptId, table.documentId],
    }),
    index("memory_mounts_document_idx").on(table.documentId),
  ],
);

// Files a read-write turn of the session changed and could not hand in,
// kept past the attempt that dropped them until a turn of a later attempt
// is told: `handed_attempt_id` is the attempt last handed the row at its
// mount, whose first finalized turn takes it away. One row per session with
// the empty path holds `more`, how many were past the paths kept.
export const memoryDroppedPaths = pgTable(
  "memory_dropped_paths",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    path: text().notNull(),
    handedAttemptId: text("handed_attempt_id"),
    more: integer(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_dropped_paths_pk",
      columns: [table.sessionId, table.path],
    }),
    check(
      "memory_dropped_paths_more_check",
      sql`(${table.path} = '') = (${table.more} IS NOT NULL) AND (${table.more} IS NULL OR ${table.more} >= 0)`,
    ),
  ],
);

// The sources behind each line of an agent's index file, by the line's hash:
// a deleted source takes its lines out without taking the whole index.
export const memoryIndexLines = pgTable(
  "memory_index_lines",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => memoryDocuments.id, { onDelete: "cascade" }),
    lineSha256: text("line_sha256").notNull(),
    sources: jsonb().$type<StoredSourceSet>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_index_lines_pk",
      columns: [table.documentId, table.lineSha256],
    }),
    check(
      "memory_index_lines_sha256_check",
      sql`${table.lineSha256} ~ ${SHA256_HEX_SQL}`,
    ),
    index("memory_index_lines_sources_idx").using(
      "gin",
      table.sources.op("jsonb_path_ops"),
    ),
  ],
);

// A workspace's ceiling on its agents' memory access. No row reads as
// `read_write`, so each agent's own setting decides.
export const memoryWorkspaceSettings = pgTable(
  "memory_workspace_settings",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id),
    accessCeiling: text("access_ceiling").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "memory_workspace_settings_access_ceiling_check",
      sql`${table.accessCeiling} IN (${sqlLiterals(MEMORY_ACCESS_VALUES)})`,
    ),
  ],
);

// A file of a turn's harvest that was not taken: its path, why, and a hash
// of its body, never the body. The same body again only moves `last_at`.
// The session and turn are a record, not a key. A harvest refused whole is
// one row too, under the path that names no file and with the turn's refusal
// as its reason. No body is named, so its hash is of the session and turn,
// and the turn asked again only moves `last_at`.
export const memoryHarvestRefusals = pgTable(
  "memory_harvest_refusals",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    path: text().notNull(),
    bodySha256: text("body_sha256").notNull(),
    reason: text().notNull(),
    // How a `size` refusal came; null for every other reason and for a row
    // from before it was recorded.
    cause: text().$type<MemoryHarvestRefusalCause>(),
    sessionId: uuid("session_id"),
    turnId: bigint("turn_id", { mode: "number" }),
    firstAt: timestamp("first_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_harvest_refusals_pk",
      columns: [table.agentId, table.path, table.bodySha256],
    }),
    foreignKey({
      name: "memory_harvest_refusals_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "memory_harvest_refusals_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    check(
      "memory_harvest_refusals_reason_check",
      sql`${table.reason} IN (${sqlLiterals([...MEMORY_HARVEST_REFUSAL_REASON_VALUES, ...MEMORY_HARVEST_TURN_REFUSAL_VALUES])})`,
    ),
    check(
      "memory_harvest_refusals_cause_check",
      sql`${table.cause} IS NULL OR (${table.reason} = 'size' AND ${table.cause} IN (${sqlLiterals(MEMORY_HARVEST_REFUSAL_CAUSE_VALUES)}))`,
    ),
    check(
      "memory_harvest_refusals_path_check",
      sql`char_length(${table.path}) BETWEEN 1 AND ${sql.raw(String(MEMORY_TITLE_MAX_LENGTH))}`,
    ),
    check(
      "memory_harvest_refusals_sha256_check",
      sql`${table.bodySha256} ~ ${SHA256_HEX_SQL}`,
    ),
    // An agent's refusals, newest first.
    index("memory_harvest_refusals_agent_last_at_idx").on(
      table.agentId,
      table.lastAt,
    ),
    // A session's delete finds its rows.
    index("memory_harvest_refusals_session_idx").on(table.sessionId),
  ],
);

// What one harvest request was answered, so that the same request sent again,
// its answer lost, is answered the same and writes nothing, whatever other
// sessions wrote since. `request_sha256` is of what the request handed in:
// a turn's next hand-in of a file differs in its base revision or its body,
// and is taken anew. `answer` holds each file's outcome in the order they
// were answered, with no path, body or line of a file: those are read again
// from the request and the revisions, so a purge leaves nothing of a file
// here. A session's rows of its earlier turns go as a later turn's is
// written: only a session's last turn hands in.
export const memoryHarvestAnswers = pgTable(
  "memory_harvest_answers",
  {
    sessionId: uuid("session_id").notNull(),
    turnId: bigint("turn_id", { mode: "number" }).notNull(),
    requestSha256: text("request_sha256").notNull(),
    answer: jsonb().$type<StoredMemoryHarvestAnswer[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_harvest_answers_pk",
      columns: [table.sessionId, table.turnId, table.requestSha256],
    }),
    foreignKey({
      name: "memory_harvest_answers_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    check(
      "memory_harvest_answers_sha256_check",
      sql`${table.requestSha256} ~ ${SHA256_HEX_SQL}`,
    ),
  ],
);
