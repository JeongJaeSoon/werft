import {
  ISOLATION_DECIDED_BY_VALUES,
  ISOLATION_DEVIATION_VALUES,
  LAUNCH_PLAN_OUTCOME_VALUES,
  SECURITY_LEVEL_VALUES,
  WORKER_RUNTIME_VALUES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";
import { sessions } from "./schema.ts";

// What the installation and the agent's setting made of a session waiting for
// a worker: launch it in a runtime, or hold it. A row is never deleted, and
// each of its two fill-once columns is set once (migration 0624 trigger): the
// launch the plan was used for, and the time a newer plan took its place. A
// plan with neither set is the session's open plan, one at most.
export const launchPlans = pgTable(
  "launch_plans",
  {
    id: uuid().primaryKey().defaultRandom(),
    // Kept past the session's purge: the row is a record of what was decided.
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    // No foreign keys on the next two: the record outlives its targets.
    workspaceId: uuid("workspace_id"),
    agentId: uuid("agent_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    outcome: text().notNull(),
    // The level asked for; `runtime` is what is launched.
    level: text().notNull(),
    // Null on a hold.
    runtime: text(),
    deviation: text(),
    decidedBy: text("decided_by").notNull(),
    // The agent row's level; null when the session has no agent.
    agentLevel: text("agent_level"),
    installedStandard: boolean("installed_standard").notNull(),
    installedHighest: boolean("installed_highest").notNull(),
    // No foreign key: the launch row goes with the session's purge, and the
    // plan stays.
    workerLaunchId: text("worker_launch_id"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("launch_plans_open_session_idx")
      .on(table.sessionId)
      .where(
        sql`${table.workerLaunchId} IS NULL AND ${table.supersededAt} IS NULL`,
      ),
    uniqueIndex("launch_plans_worker_launch_idx")
      .on(table.workerLaunchId)
      .where(sql`${table.workerLaunchId} IS NOT NULL`),
    // The agent's last launch at the highest level, which the admins' line
    // about a lowered launch is keyed by.
    index("launch_plans_agent_highest_idx")
      .on(table.agentId, table.createdAt)
      .where(sql`${table.runtime} = 'highest'`),
    check(
      "launch_plans_outcome_check",
      sql`${table.outcome} IN (${sqlLiterals(LAUNCH_PLAN_OUTCOME_VALUES)})`,
    ),
    check(
      "launch_plans_level_check",
      sql`${table.level} IN (${sqlLiterals(SECURITY_LEVEL_VALUES)})`,
    ),
    check(
      "launch_plans_runtime_check",
      sql`${table.runtime} IS NULL OR ${table.runtime} IN (${sqlLiterals(WORKER_RUNTIME_VALUES)})`,
    ),
    check(
      "launch_plans_deviation_check",
      sql`${table.deviation} IS NULL OR ${table.deviation} IN (${sqlLiterals(ISOLATION_DEVIATION_VALUES)})`,
    ),
    check(
      "launch_plans_decided_by_check",
      sql`${table.decidedBy} IN (${sqlLiterals(ISOLATION_DECIDED_BY_VALUES)})`,
    ),
    check(
      "launch_plans_agent_level_check",
      sql`${table.agentLevel} IS NULL OR ${table.agentLevel} IN (${sqlLiterals(SECURITY_LEVEL_VALUES)})`,
    ),
    check(
      "launch_plans_runtime_outcome_check",
      sql`(${table.outcome} = 'launch') = (${table.runtime} IS NOT NULL)`,
    ),
    check(
      "launch_plans_hold_unused_check",
      sql`${table.outcome} = 'launch' OR ${table.workerLaunchId} IS NULL`,
    ),
    check(
      "launch_plans_used_or_superseded_check",
      sql`${table.workerLaunchId} IS NULL OR ${table.supersededAt} IS NULL`,
    ),
  ],
);
