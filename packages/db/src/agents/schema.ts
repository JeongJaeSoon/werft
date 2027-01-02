import {
  AGENT_CHARACTER_COLOR_VALUES,
  AGENT_CHARACTER_KIND_VALUES,
  AGENT_DESCRIPTION_MAX_LENGTH,
  AGENT_KIND_VALUES,
  AGENT_STATUS_VALUES,
  type BuiltinToolPermissions,
  CONVERSATION_ROLLOUT_VALUES,
  DEFAULT_SECURITY_LEVEL,
  DOCKER_POLICY_VALUES,
  MEMORY_ACCESS_VALUES,
  SECURITY_LEVEL_VALUES,
  WERFT_CONFIG_READ_OUTCOMES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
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
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  catalogRepositories,
  memberTeams,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

export const AGENT_ACTIVATION_EVENT_KINDS = [
  "release_created",
  "activated",
] as const;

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
    /**
     * The drawing beside the name, both or neither. Neither: an API before
     * the columns made the agent, and `characterOf` answers from its id.
     */
    characterKind: text("character_kind"),
    characterColor: text("character_color"),
    status: text().notNull().default("active"),
    /**
     * An owner's emergency stop of the whole agent, set together and held
     * while `status` is `paused`; cleared by turning it on again. An agent
     * deleted while stopped keeps them, as the record of its stop.
     */
    emergencyStoppedAt: timestamp("emergency_stopped_at", {
      withTimezone: true,
    }),
    emergencyStoppedBy: uuid("emergency_stopped_by").references(() => users.id),
    emergencyStopReason: text("emergency_stop_reason"),
    activeReleaseId: text("active_release_id"),
    activationRevision: integer("activation_revision").notNull().default(-1),
    slackMentionOnly: boolean("slack_mention_only").notNull().default(true),
    /**
     * How the agent answers when called: `on` as a conversation, `off` and
     * `shadow` by opening a session. Raised to `on` once the install has a
     * conversation runtime (`raiseToAnswering`).
     */
    conversationRollout: text("conversation_rollout")
      .$type<"off" | "shadow" | "on">()
      .notNull()
      .default("off"),
    /**
     * A new agent's first day, which holds back only its speaking first. It is
     * created waiting for the first channel a person invites it to, then
     * listens for a day from when that channel could be heard
     * (`conversationShadowSince`: the invite, or a private channel's
     * approval). Both are clear once the day is over.
     */
    conversationShadowAwaitsInvite: boolean("conversation_shadow_awaits_invite")
      .notNull()
      .default(false),
    conversationShadowSince: timestamp("conversation_shadow_since", {
      withTimezone: true,
    }),
    /**
     * When the agent's own first day began and when the pass ended it, kept
     * for the result the console shows afterwards. Written together, only by
     * that pass; agents from before the columns have none.
     */
    shadowDayStartedAt: timestamp("shadow_day_started_at", {
      withTimezone: true,
    }),
    shadowDayEndedAt: timestamp("shadow_day_ended_at", {
      withTimezone: true,
    }),
    /**
     * Whether the agent speaks first in channels: judges messages no one
     * addressed to it and proposes tasks. Off, every channel hears mentions
     * alone, whatever its listen setting says; answers to a mention go on.
     */
    proactiveEnabled: boolean("proactive_enabled").notNull().default(true),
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
    /**
     * `SECURITY_LEVEL_VALUES`: the fence the agent's workers run inside, read
     * when a worker starts. On the row like `packages_enabled`, so a change
     * makes no release.
     */
    securityLevel: text("security_level")
      .notNull()
      .default(DEFAULT_SECURITY_LEVEL),
    /**
     * `DOCKER_POLICY_VALUES`: `blocked` is the owner's refusal of Docker for
     * the agent; `repository` leaves it to the attached repository's file. On
     * the row, so a change makes no release.
     */
    dockerPolicy: text("docker_policy").notNull().default("repository"),
    /**
     * An owner let MCP calls use the agent's own account in every public
     * channel no one set by hand, later ones included. On the row, so a change
     * makes no release.
     */
    agentAccountPublicChannels: boolean("agent_account_public_channels")
      .notNull()
      .default(false),
    dmEnabled: boolean("dm_enabled").notNull().default(true),
    /**
     * An owner turned WebSearch off for this agent alone. Read at every claim
     * and every model call, so it needs no release; while its workspace has
     * WebSearch off it changes nothing.
     */
    webSearchOff: boolean("web_search_off").notNull().default(false),
    /**
     * An owner turned the search of public Slack channels off for this agent
     * alone. Read at every search, so it needs no release; while its
     * workspace has it off it changes nothing.
     */
    channelSearchOff: boolean("channel_search_off").notNull().default(false),
    /**
     * The engine's own tools the agent's settings ask about or block
     * (`builtinToolPermissionsOf`). Read at every claim, and a change sends
     * its workers away before their next turn; no release holds it.
     */
    builtinTools: jsonb("builtin_tools")
      .$type<Partial<BuiltinToolPermissions>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /**
     * The releases it ran on before whose own denies of MCP tools hold on, by
     * tool, until a person chooses for the tool (`agentToolRulesOf`).
     */
    releaseDeniesStanding: text("release_denies_standing")
      .array()
      .notNull()
      .default([]),
    /**
     * An owner lets this agent's sessions read unlisted public addresses.
     * Read at every question the egress proxy asks, so it needs no release;
     * the workspace can have it on for every agent instead.
     */
    publicWebRead: boolean("public_web_read").notNull().default(false),
    /**
     * `MEMORY_ACCESS_VALUES`: whether the agent's memory folder is mounted and
     * harvested. On the row like `name`, so a change mints no version.
     */
    memoryAccess: text("memory_access").notNull().default("off"),
    /**
     * `assistant` is the workspace's one assistant, which every person has to
     * themselves. Set at creation and never changed.
     */
    kind: text("kind").notNull().default("agent"),
    /**
     * Its managers administer the agent. The assistant's is an archived one
     * with no people, which the insert's trigger gives it: read as no team.
     */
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
    uniqueIndex("agents_one_assistant_idx")
      .on(table.workspaceId)
      .where(sql`${table.kind} = 'assistant' AND ${table.deletedAt} IS NULL`),
    check(
      "agents_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(AGENT_KIND_VALUES))})`,
    ),
    // It works with its person's own accounts and hands the rest to an agent.
    check(
      "agents_assistant_closed_check",
      sql`${table.kind} <> 'assistant' OR (NOT ${table.githubEnabled} AND NOT ${table.packagesEnabled} AND ${table.dockerPolicy} = 'blocked')`,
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
    // What a table only the assistant has rows in references.
    unique("agents_workspace_id_kind_key").on(
      table.workspaceId,
      table.id,
      table.kind,
    ),
    foreignKey({
      name: "agents_active_release_fk",
      columns: [table.id, table.activeReleaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    check(
      "agents_emergency_stop_check",
      sql`(${table.emergencyStoppedAt} IS NULL) = (${table.emergencyStoppedBy} IS NULL) AND (${table.emergencyStoppedAt} IS NULL) = (${table.emergencyStopReason} IS NULL) AND (${table.emergencyStoppedAt} IS NULL OR ${table.status} IN ('paused', 'archived'))`,
    ),
    check(
      "agents_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(AGENT_STATUS_VALUES))})`,
    ),
    check(
      "agents_memory_access_check",
      sql`${table.memoryAccess} IN (${sqlLiterals(MEMORY_ACCESS_VALUES)})`,
    ),
    check(
      "agents_security_level_check",
      sql`${table.securityLevel} IN (${sqlLiterals(SECURITY_LEVEL_VALUES)})`,
    ),
    check(
      "agents_docker_policy_check",
      sql`${table.dockerPolicy} IN (${sqlLiterals(DOCKER_POLICY_VALUES)})`,
    ),
    check(
      "agents_builtin_tools_check",
      sql`jsonb_typeof(${table.builtinTools}) = 'object' AND ${table.builtinTools} - ARRAY['shell', 'file_edit', 'web'] = '{}'::jsonb AND coalesce(${table.builtinTools} ->> 'shell', 'ask') IN ('ask', 'block') AND coalesce(${table.builtinTools} ->> 'file_edit', 'ask') IN ('ask', 'block') AND coalesce(${table.builtinTools} ->> 'web', 'ask') IN ('ask', 'block')`,
    ),
    check(
      "agents_character_check",
      sql`(${table.characterKind} IS NULL) = (${table.characterColor} IS NULL) AND ${table.characterKind} IN (${sqlLiterals(AGENT_CHARACTER_KIND_VALUES)}) AND ${table.characterColor} IN (${sqlLiterals(AGENT_CHARACTER_COLOR_VALUES)})`,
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
    // Not in the release id: the snapshot's commit already fixes it.
    instructionsLength: integer("instructions_length"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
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
      "agent_releases_instructions_length_check",
      sql`${table.instructionsLength} IS NULL OR ${table.instructionsLength} >= 0`,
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

// What the last read of a repository branch's `.werft/config.yaml` came to,
// and the last config that passed. No row reads as "not read yet". Only api
// roles reach GitHub, so the scheduler reads this table instead of the file.
// A read that started earlier never overwrites the result of one that
// started later (`checked_at` is the start of the read).
export const repositoryConfigs = pgTable(
  "repository_configs",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id, { onDelete: "cascade" }),
    branch: text().notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    outcome: text().notNull(),
    // Names of fields and codes only, never a value from the file.
    reason: text(),
    line: integer(),
    headCommit: text("head_commit"),
    goodCommit: text("good_commit"),
    goodConfig: jsonb("good_config").$type<unknown>(),
    goodAt: timestamp("good_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.repositoryId, table.branch],
    }),
    check(
      "repository_configs_outcome_check",
      sql`${table.outcome} IN (${sqlLiterals(WERFT_CONFIG_READ_OUTCOMES)})`,
    ),
    check(
      "repository_configs_good_check",
      sql`(${table.goodCommit} IS NULL) = (${table.goodConfig} IS NULL) AND (${table.goodCommit} IS NULL) = (${table.goodAt} IS NULL)`,
    ),
  ],
);
