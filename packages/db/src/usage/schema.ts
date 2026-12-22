import {
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  type ConversationRepositoryReadTool,
  REPOSITORY_READ_OUTCOME_VALUES,
  type RepositoryReadOutcome,
} from "@werft-ai/contracts/repository-reads";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agentUsage, memberships, memberTeams, users } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";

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
    // The 1-hour part of cache_creation_input_tokens. Null on a pair from
    // before the column until the start pass (cache-hour-writes.ts) sums its
    // calls; the trigger leaves a null as it is.
    cacheCreation1hInputTokens: bigint("cache_creation_1h_input_tokens", {
      mode: "number",
    }),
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

// Agents' own conversation turns' repository reads counted by tool and what
// each came to, every agent's alike, for the platform metrics. Never deleted,
// so a count only grows.
export const conversationRepositoryReadTallies = pgTable(
  "conversation_repository_read_tallies",
  {
    tool: text().$type<ConversationRepositoryReadTool>().notNull(),
    outcome: text().$type<RepositoryReadOutcome>().notNull(),
    count: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "conversation_repository_read_tallies_pk",
      columns: [table.tool, table.outcome],
    }),
    check(
      "conversation_repository_read_tallies_tool_check",
      sql`${table.tool} IN (${sql.raw(sqlList(CONVERSATION_REPOSITORY_READ_TOOL_VALUES))})`,
    ),
    check(
      "conversation_repository_read_tallies_outcome_check",
      sql`${table.outcome} IN (${sql.raw(sqlList(REPOSITORY_READ_OUTCOME_VALUES))})`,
    ),
    check(
      "conversation_repository_read_tallies_count_check",
      sql`${table.count} > 0`,
    ),
  ],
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
