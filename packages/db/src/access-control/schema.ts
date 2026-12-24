import {
  ACTOR_KIND_VALUES,
  type AccessAxis,
  type AccessGranted,
  type AccessRule,
  AGENT_IDENTITY_PROVIDER_VALUES,
  AGENT_IDENTITY_STATUS_VALUES,
  AUTH_ATTEMPT_KIND_VALUES,
  AUTHORIZATION_OUTCOME_VALUES,
  type AuthAttemptKind,
  ENV_VARIABLE_KIND_VALUES,
  ENV_VARIABLE_NAME_PATTERN,
  ENV_VARIABLE_VALUE_MAX_BYTES,
  LINKED_ACCOUNT_PROVIDER_VALUES,
  LINKED_ACCOUNT_REVOKED_REASON_VALUES,
  LINKED_ACCOUNT_STATUS_VALUES,
  NEW_SESSION_SHARE_SCOPE_VALUES,
  type NewSessionShareScope,
  PHOTO_CONTENT_TYPE_VALUES,
  type PhotoContentType,
  SESSION_SHARE_SCOPE_VALUES,
  TEAM_MEMBER_ROLE_VALUES,
  USER_LOCALE_VALUES,
  type UserLocale,
  VIEW_MARK_VALUES,
  type ViewMark,
  WORKSPACE_ROLE_VALUES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions, slackInstallations } from "../schema.ts";
import {
  ACTIONS_FOR_RESOURCE_SQL,
  AUDIENCE_KINDS_SQL,
  bytea,
  GRANT_ACTIONS_SQL,
  oneDimensional,
  RESOURCE_KINDS_SQL,
  SESSION_SCOPES_SQL,
  sqlList,
} from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

// Identity. One workspace per installation for now; every row added by the
// interface track carries a workspace_id. Vocabularies are CHECK constraints
// rather than pg enums so that widening one is a plain additive migration. They
// take values from the contracts, GRANT_RESOURCE_KIND_VALUES above a subset.
export const workspaces = pgTable("workspaces", {
  id: uuid().primaryKey(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  settings: jsonb().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  // The one admin who may read others' conversations for audit. Constraint
  // triggers hold them a live admin of this workspace.
  primaryOwnerUserId: uuid("primary_owner_user_id").references(() => users.id),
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
    // Who sees the next session the person opens in the console, as they
    // last chose it there; null until they first choose, read as workspace.
    // Kept through leaving and rejoining the workspace.
    newSessionShareScope: text(
      "new_session_share_scope",
    ).$type<NewSessionShareScope>(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    // Login resolves a user's workspaces; the PK leads with workspace_id.
    index("memberships_user_idx").on(table.userId),
    check(
      "memberships_role_check",
      sql`${table.role} IN (${sqlLiterals(WORKSPACE_ROLE_VALUES)})`,
    ),
    check(
      "memberships_new_session_share_scope_check",
      sql`${table.newSessionShareScope} IN (${sqlLiterals(NEW_SESSION_SHARE_SCOPE_VALUES)})`,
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

/**
 * The photo a person's external account gave at their last sign-in with it.
 * `login_method_id` names that account: unlinking it deletes the row.
 */
export const userPhotos = pgTable(
  "user_photos",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    loginMethodId: uuid("login_method_id")
      .notNull()
      .references(() => loginMethods.id),
    contentType: text("content_type").$type<PhotoContentType>().notNull(),
    bytes: bytea().notNull(),
    /** The start of the bytes' sha256, for the address a browser caches by. */
    version: text().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("user_photos_login_method_idx").on(table.loginMethodId),
    check(
      "user_photos_content_type_check",
      sql`${table.contentType} IN (${sqlLiterals(PHOTO_CONTENT_TYPE_VALUES)})`,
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
    /**
     * The most days a sign-in and each kind of API key may live; null is no
     * maximum. The defaults mirror contracts'
     * CREDENTIAL_LIFETIME_DEFAULT_DAYS.
     */
    webSessionMaxDays: integer("web_session_max_days").default(90),
    personalKeyMaxDays: integer("personal_key_max_days").default(365),
    agentKeyMaxDays: integer("agent_key_max_days").default(365),
    operatorKeyMaxDays: integer("operator_key_max_days").default(365),
    orgAdminKeyMaxDays: integer("org_admin_key_max_days").notNull().default(90),
  },
  (table) => [
    check("login_settings_single_row_check", sql`${table.id}`),
    // A null column passes: a check fails only on false.
    check(
      "login_settings_lifetime_days_check",
      sql`${table.webSessionMaxDays} BETWEEN 1 AND 365 AND ${table.personalKeyMaxDays} BETWEEN 1 AND 365 AND ${table.agentKeyMaxDays} BETWEEN 1 AND 365 AND ${table.operatorKeyMaxDays} BETWEEN 1 AND 365 AND ${table.orgAdminKeyMaxDays} BETWEEN 1 AND 365`,
    ),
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
    // An audit read's; no CHECK, so a release reads a category a later one
    // added.
    justificationCategory: text("justification_category"),
    justificationReference: text("justification_reference"),
    policyVersion: text("policy_version").notNull(),
    requestId: text("request_id").notNull(),
    // Access decisions; null on every other row, save the turn an audit read
    // of tool calls opened.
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
    // An allow nothing but the record itself asks to keep (a read, a
    // session write): on record like every decision, and left out of the
    // audit list unless it is asked for. False on rows from before it.
    ordinaryAllow: boolean("ordinary_allow").notNull().default(false),
  },
  (table) => [
    index("authz_decisions_request_idx").on(table.requestId),
    index("authz_decisions_at_idx").on(table.at),
    // The owner's audit list reads one workspace's rows newest first.
    index("authz_decisions_owner_at_idx").on(table.ownerId, table.at),
    // The list as it reads by default, past the ordinary allows that
    // outnumber its rows.
    index("authz_decisions_listed_idx")
      .on(table.ownerId, table.at)
      .where(sql`NOT ${table.ordinaryAllow}`),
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

// How often an ordinary allow of a read came within one hour, beside the one
// authz_decisions row that hour keeps of it (a row no write may change). No
// foreign key, as on that table. A row only counts up: its migration's
// trigger refuses every other update, and the apps' role may not delete one.
export const authzDecisionRepeats = pgTable(
  "authz_decision_repeats",
  {
    decisionId: uuid("decision_id").primaryKey(),
    // sha256 of the decision row less its id and its request's: what makes
    // a read the same one come again.
    readKey: bytea("read_key").notNull(),
    // The hour, UTC, whose reads the row counts.
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    // The reads of that hour, the first (the decision row's) among them.
    count: integer().notNull().default(1),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("authz_decision_repeats_window_key").on(
      table.readKey,
      table.windowStart,
    ),
    check("authz_decision_repeats_count_check", sql`${table.count} >= 1`),
  ],
);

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
    // personal: a member's own; agent: one agent's; operator: outside any
    // workspace, no longer issued, and every one of them revoked.
    kind: text().notNull(),
    name: text(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** An agent key's agent, whose sessions it reaches and nothing else. */
    agentId: uuid("agent_id"),
    // Unindexed so the throttled touch stays a HOT update (touchApiKey).
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /**
     * When an admin applied the kind's lifetime to this key, which had no
     * expiry, and gave it one. Its owner is told from this.
     */
    lifetimeAppliedAt: timestamp("lifetime_applied_at", {
      withTimezone: true,
    }),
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

// Mirror contracts' CREDENTIAL_BINDING_TARGET_VALUES and CREDENTIAL_REF
// pattern; schema.test.ts asserts they agree.
export const CREDENTIAL_BINDING_TARGETS = ["agent", "agent_identity"] as const;
export const CREDENTIAL_REF_PATTERN = "^[a-z0-9][a-z0-9._:/-]{0,127}$";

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
    /**
     * The Slack channel where the announcements of the agents this team
     * manages go (a `C…` or `G…` id); null until a person names one.
     */
    managingSlackChannelId: text("managing_slack_channel_id"),
  },
  (table) => [
    unique("member_teams_workspace_id_key").on(table.workspaceId, table.id),
    check(
      "member_teams_managing_slack_channel_check",
      sql`${table.managingSlackChannelId} IS NULL OR ${table.managingSlackChannelId} ~ '^[CG][A-Z0-9]{1,63}$'`,
    ),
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

// What a caller may do through an agent, one row per caller target: the
// workspace, a team, a Slack channel, or (stored, not taken by the v1 API) a
// person. `tools_deny` lists what is refused (`credentials_deny` is retired
// and no longer read);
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
