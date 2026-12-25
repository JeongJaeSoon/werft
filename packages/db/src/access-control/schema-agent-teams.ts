import type { AgentTeamChangeRecord } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, memberTeams } from "../schema.ts";

/**
 * Which team managed an agent when: `[started_at, ended_at)`, one after the
 * other with no gap, the first from -infinity and the last to infinity. What
 * was shared with "the team", and what was spent, stays with the team of its
 * moment. Triggers on `agents` write it, so no path that moves an agent can
 * leave it out. The time under the holding team of migration 0243 counts as
 * its next team's.
 */
export const agentTeamPeriods = pgTable(
  "agent_team_periods",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: uuid("team_id").notNull(),
    // Infinite ends: compare them in SQL, never read them as a Date.
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true })
      .notNull()
      .default(sql`'infinity'`),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.startedAt] }),
    foreignKey({
      name: "agent_team_periods_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_team_periods_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    index("agent_team_periods_team_idx").on(table.teamId),
    check(
      "agent_team_periods_order_check",
      sql`${table.startedAt} < ${table.endedAt}`,
    ),
  ],
);

/**
 * The last change of an agent's managing team, for the new team to look
 * through: a trigger on `agents` writes the row, and the change itself its
 * `record` of what it cut, null for one made before any was. A `*_reviewed_at`
 * is set once someone who manages the agent went through that part; a later
 * change starts over.
 */
export const agentTeamChanges = pgTable(
  "agent_team_changes",
  {
    agentId: uuid("agent_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    fromTeamId: uuid("from_team_id").notNull(),
    toTeamId: uuid("to_team_id").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
    record: jsonb().$type<AgentTeamChangeRecord>(),
    connectionsReviewedAt: timestamp("connections_reviewed_at", {
      withTimezone: true,
    }),
    repositoriesReviewedAt: timestamp("repositories_reviewed_at", {
      withTimezone: true,
    }),
    routinesReviewedAt: timestamp("routines_reviewed_at", {
      withTimezone: true,
    }),
    keysReviewedAt: timestamp("keys_reviewed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "agent_team_changes_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_team_changes_from_team_fk",
      columns: [table.workspaceId, table.fromTeamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
    foreignKey({
      name: "agent_team_changes_to_team_fk",
      columns: [table.workspaceId, table.toTeamId],
      foreignColumns: [memberTeams.workspaceId, memberTeams.id],
    }),
  ],
);
