import {
  GITHUB_APP_ROLE_VALUES,
  GITHUB_WEBHOOK_FAILURE_VALUES,
  type GitHubAppRole,
  type GitHubCeiling,
  type GitHubFeatures,
  type GitHubWebhookFailure,
} from "@werft-ai/contracts";
import {
  GITHUB_MENTION_OUTCOMES,
  GITHUB_MENTION_STATES,
  GITHUB_WORDS_SOURCES,
  GITHUB_WORK_ENDS,
  GITHUB_WORK_ROLES,
  GITHUB_WORK_STARTS,
  type GitHubMentionOutcome,
  type GitHubMentionState,
  type GitHubWordsSource,
  type GitHubWorkEnd,
  type GitHubWorkRole,
  type GitHubWorkStart,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, receipts, sessions, users, workspaces } from "../schema.ts";
import { bytea, retireColumns } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

/**
 * Where GitHub's App webhooks enter, for the whole installation: one row,
 * absent until an owner saves one.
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

/**
 * App webhook deliveries whose signature a connection's secret verified, one
 * row per such connection. Only what the console shows: never the body, the
 * signature or the sender's address. The reconciler keeps it short.
 */
export const githubWebhookDeliveries = pgTable(
  "github_webhook_deliveries",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    event: text(),
    /** `owner/name`; null for an event of no one repository. */
    repository: text(),
    /** Null: handled. */
    failure: text().$type<GitHubWebhookFailure>(),
  },
  (table) => [
    index("github_webhook_deliveries_connection_idx").on(
      table.connectionId,
      table.receivedAt,
    ),
    index("github_webhook_deliveries_workspace_idx").on(table.workspaceId),
    check(
      "github_webhook_deliveries_failure_check",
      sql`${table.failure} IN (${sqlLiterals(GITHUB_WEBHOOK_FAILURE_VALUES)})`,
    ),
  ],
);

/**
 * Requests that named a connection's App with a signature no secret
 * verified. Anyone can send those, so they get one row per connection,
 * whose writes stop at a limit per hour.
 */
export const githubWebhookMismatches = pgTable("github_webhook_mismatches", {
  connectionId: uuid("connection_id")
    .primaryKey()
    .references(() => githubApps.id, { onDelete: "cascade" }),
  lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
  /** Requests per hour since the epoch, for the last 24 of them. */
  hours: jsonb().$type<Record<string, number>>().notNull(),
});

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
 * connection id goes null and the gate refuses until an owner re-pins it or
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

/**
 * Retired: v0.10.0 still reads it. A GitHub Packages token is a secret like
 * any other now, and the value this told of is gone from `secret_values`.
 */
export const githubPackagesSettings = pgTable("github_packages_settings", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id),
  allowlist: jsonb().notNull(),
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

/**
 * The names an agent has pushed or merged to on GitHub, as a branch or a tag
 * (`pushed_at`), which run no workflow for an agent, and those a run may be
 * starting on, which take neither until `run_starts_before`. A workflow is run
 * on a name, which GitHub reads as either, so both kinds share one row. Names
 * no session and is never deleted: the rule outlives both.
 */
export const agentPushedBranches = pgTable(
  "agent_pushed_branches",
  {
    /** GitHub's own number, which a rename or a new registration keeps. */
    githubRepositoryId: bigint("github_repository_id", {
      mode: "number",
    }).notNull(),
    /** The short name, without `refs/heads/` or `refs/tags/`. */
    branch: text().notNull(),
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
    /** Set besides `pushed_at` when what an agent pushed was a tag. */
    taggedAt: timestamp("tagged_at", { withTimezone: true }),
    /**
     * Merges sent whose end nobody has told. One that never is told stays,
     * and the branch counts as merged into.
     */
    mergesOpen: integer("merges_open").notNull().default(0),
    runStartsBefore: timestamp("run_starts_before", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "agent_pushed_branches_pkey",
      columns: [table.githubRepositoryId, table.branch],
    }),
  ],
);

/**
 * Which session a pull request is the work of. One open row at most holds a
 * pull request, and what comes in for it goes to that session alone. A row
 * begins as the session opens the pull request or takes it over, and ends as
 * the pull request or the session does, or as another session takes it over.
 * How the session waits for what comes in is its `agent_waits` row.
 */
export const githubWork = pgTable(
  "github_work",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** GitHub's own number, which a rename or a new registration keeps. */
    githubRepositoryId: bigint("github_repository_id", {
      mode: "number",
    }).notNull(),
    /** The repository as the catalog has it, which the waits name it by. */
    repositoryId: text("repository_id").notNull(),
    pullRequestNumber: integer("pull_request_number").notNull(),
    role: text().$type<GitHubWorkRole>().notNull().default("holder"),
    startedBy: text("started_by").$type<GitHubWorkStart>().notNull(),
    /** The turn whose request the work carries on. */
    turnSequence: integer("turn_sequence").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * When its wait is armed if nothing has by then: set with the row, so a
     * server that stops in between leaves no pull request unwatched.
     */
    armAt: timestamp("arm_at", { withTimezone: true }),
    /** When a person turned off going on by itself. */
    repliesOffAt: timestamp("replies_off_at", { withTimezone: true }),
    /** When the read under way began, and the last one that ended. */
    readingSince: timestamp("reading_since", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** When GitHub last said something new is there. */
    signalledAt: timestamp("signalled_at", { withTimezone: true }),
    /**
     * Commits pushed for a failure that failed again, in a row; the last
     * failure counted, by commit and runs, and when; and when the third of
     * them stopped it.
     */
    fixesFailed: integer("fixes_failed").notNull().default(0),
    failedChecks: bigint("failed_checks", { mode: "number" }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    ciStoppedAt: timestamp("ci_stopped_at", { withTimezone: true }),
    /** When the pull request is told of the stop; null once it was. */
    ciTellAt: timestamp("ci_tell_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason").$type<GitHubWorkEnd>(),
  },
  (table) => [
    foreignKey({
      name: "github_work_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    uniqueIndex("github_work_holder_uniq")
      .on(table.githubRepositoryId, table.pullRequestNumber)
      .where(sql`${table.endedAt} IS NULL AND ${table.role} = 'holder'`),
    uniqueIndex("github_work_agent_uniq")
      .on(table.githubRepositoryId, table.pullRequestNumber, table.agentId)
      .where(sql`${table.endedAt} IS NULL`),
    index("github_work_session_idx").on(table.sessionId),
    index("github_work_arm_idx")
      .on(table.armAt)
      .where(sql`${table.armAt} IS NOT NULL AND ${table.endedAt} IS NULL`),
    index("github_work_tell_idx")
      .on(table.ciTellAt)
      .where(sql`${table.ciTellAt} IS NOT NULL`),
    check(
      "github_work_role_check",
      sql`${table.role} IN (${sqlLiterals(GITHUB_WORK_ROLES)})`,
    ),
    check(
      "github_work_started_by_check",
      sql`${table.startedBy} IN (${sqlLiterals(GITHUB_WORK_STARTS)})`,
    ),
    check(
      "github_work_end_check",
      sql`(${table.endedAt} IS NULL) = (${table.endReason} IS NULL)
        AND (${table.endReason} IS NULL OR ${table.endReason} IN (${sqlLiterals(GITHUB_WORK_ENDS)}))`,
    ),
    check(
      "github_work_numbers_check",
      sql`${table.githubRepositoryId} > 0 AND ${table.pullRequestNumber} > 0 AND ${table.fixesFailed} >= 0`,
    ),
  ],
);

/**
 * The texts on GitHub that call the App, one row each for good: the same one
 * delivered again, read again or edited later is the same row. Never what it
 * says, which is read from GitHub as it is worked on.
 */
export const githubMentions = pgTable(
  "github_mentions",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** GitHub's own number, which a rename or a new registration keeps. */
    githubRepositoryId: bigint("github_repository_id", {
      mode: "number",
    }).notNull(),
    repositoryId: text("repository_id").notNull(),
    /** The issue's or pull request's. */
    number: integer().notNull(),
    source: text().$type<GitHubWordsSource>().notNull(),
    /** 0 for the issue's or pull request's own text. */
    commentId: bigint("comment_id", { mode: "number" }).notNull(),
    /** GitHub's own number of who wrote it, which a new login keeps. */
    authorId: bigint("author_id", { mode: "number" }).notNull(),
    authorLogin: text("author_login").notNull(),
    state: text().$type<GitHubMentionState>().notNull().default("received"),
    outcome: text().$type<GitHubMentionOutcome>(),
    /** No foreign key, like `session_id`: the row outlives both. */
    agentId: uuid("agent_id"),
    sessionId: uuid("session_id"),
    turnSequence: integer("turn_sequence"),
    /** It asks for a change, not only for an answer. */
    asksChange: boolean("asks_change").notNull().default(false),
    attempts: integer().notNull().default(0),
    /** When a pass may take it; past it while one has it. Null: settled. */
    nextTryAt: timestamp("next_try_at", { withTimezone: true }).defaultNow(),
    /** The comment that answered it, or told how the turn before ended. */
    answerId: bigint("answer_id", { mode: "number" }),
    /** The comments the agent answered with, by the turn each is of. */
    answers: jsonb().$type<Record<string, number>>().notNull().default({}),
    /** Whether it only asks to stop; null until it was looked at. */
    asksStop: boolean("asks_stop"),
    /**
     * The agent it is for, as far as that is settled before it is decided on.
     * For the order of an issue's calls alone: it is nobody's answer.
     */
    meantAgentId: uuid("meant_agent_id"),
    /** When its writer wrote it, or edited it last: GitHub's own time. */
    calledAt: timestamp("called_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The pull request's head as it was written; null where not known. */
    headSha: text("head_sha"),
    /** The branch it was to be merged into as it was read; the same. */
    base: text(),
    /** A hash of which comments after it its turn was made with. */
    heard: text(),
    /** When GitHub last said that its writer may write to the repository. */
    writerSeenAt: timestamp("writer_seen_at", { withTimezone: true }),
    /** The attempt whose worker was told of it at its claim. */
    toldAttemptId: text("told_attempt_id"),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("github_mentions_text_uniq").on(
      table.githubRepositoryId,
      table.number,
      table.source,
      table.commentId,
    ),
    index("github_mentions_due_idx")
      .on(table.nextTryAt)
      .where(sql`${table.nextTryAt} IS NOT NULL`),
    index("github_mentions_session_idx")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    check(
      "github_mentions_source_check",
      sql`${table.source} IN (${sqlLiterals(GITHUB_WORDS_SOURCES)})
        AND (${table.commentId} = 0) = (${table.source} = 'item')`,
    ),
    check(
      "github_mentions_state_check",
      sql`${table.state} IN (${sqlLiterals(GITHUB_MENTION_STATES)})
        AND (${table.state} NOT IN ('waiting', 'working') OR (${table.sessionId} IS NOT NULL AND ${table.agentId} IS NOT NULL))
        AND (${table.state} <> 'working' OR ${table.turnSequence} IS NOT NULL)`,
    ),
    check(
      "github_mentions_settled_check",
      sql`(${table.state} = 'settled') = (${table.outcome} IS NOT NULL)
        AND (${table.state} = 'settled') = (${table.settledAt} IS NOT NULL)
        AND (${table.state} = 'settled') = (${table.nextTryAt} IS NULL)
        AND (${table.outcome} IS NULL OR ${table.outcome} IN (${sqlLiterals(GITHUB_MENTION_OUTCOMES)}))`,
    ),
  ],
);

/**
 * The repositories read for texts that call the App, and from when each list
 * is read. One no agent works on any more has no row, so nothing written
 * meanwhile is taken for a call once one does again.
 */
export const githubMentionReads = pgTable(
  "github_mention_reads",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    repositoryId: text("repository_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    itemsSince: timestamp("items_since", { withTimezone: true })
      .notNull()
      .defaultNow(),
    commentsSince: timestamp("comments_since", { withTimezone: true })
      .notNull()
      .defaultNow(),
    linesSince: timestamp("lines_since", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Past it while a read is under way. */
    nextReadAt: timestamp("next_read_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** When GitHub last said something was written there. */
    signalledAt: timestamp("signalled_at", { withTimezone: true }),
    readingSince: timestamp("reading_since", { withTimezone: true }),
    /** The name its App is called by there; null until a read went through. */
    appSlug: text("app_slug"),
  },
  (table) => [
    primaryKey({
      name: "github_mention_reads_pkey",
      columns: [table.workspaceId, table.repositoryId],
    }),
    index("github_mention_reads_due_idx").on(table.nextReadAt),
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
    features: jsonb().$type<GitHubFeatures>().notNull(),
    actionsAllow: jsonb("actions_allow").$type<unknown[]>().notNull(),
    // Retired: v0.9.0 still clears it at every save.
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
      "agent_github_settings_push_attached_check",
      sql`${table.pushAttached} IS NULL OR ${table.pushAttached} IN ('allow','ask','deny')`,
    ),
  ],
);
retireColumns(agentGitHubSettings, "startRepositoryId");

/** A value in `secret_values`, under the row's own `<kind>:<id>`. */
export type SettingsCredentialSource = "stored";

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
    // What the git host was judged as: `private` for one the operator's
    // private allowlist named when this column came, null for every other
    // row, which each grant judges again under the public rules.
    network: text().$type<"public" | "private">(),
  },
  (table) => [
    // One with a credential of its own keeps its number beside the console
    // App's row of the same repository.
    uniqueIndex("catalog_repositories_app_github_id_key")
      .on(table.githubRepositoryId)
      .where(
        sql`${table.removedAt} IS NULL AND ${table.authKind} = 'github_app'`,
      ),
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
      "catalog_repositories_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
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
