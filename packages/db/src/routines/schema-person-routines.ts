import type {
  PersonRoutinePausedReason,
  PersonRoutineRunReason,
  PersonRoutineState,
  RequesterAuth,
  RoutineSchedule,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import type { RoutineRunState } from "@werft-ai/platform";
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
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import { ROUTINE_RUN_STATE_VALUES } from "./schema.ts";

/** No read answers a `deleted` one. */
export type StoredPersonRoutineState = PersonRoutineState | "deleted";

const PERSON_ROUTINE_STATE_VALUES = [
  "draft",
  "on",
  "paused",
  "ended",
  "deleted",
] as const satisfies readonly StoredPersonRoutineState[];
const PERSON_ROUTINE_PAUSED_REASON_VALUES = [
  "person",
  "misses",
  "unable",
] as const satisfies readonly PersonRoutinePausedReason[];
const PERSON_ROUTINE_RUN_REASON_VALUES = [
  "previous_run_open",
  "server_down",
  "failed",
  "agent_stopped",
  "budget_refused",
  "budget_zero",
  "provider_refused",
] as const satisfies readonly PersonRoutineRunReason[];

/**
 * A routine of one person with the assistant, whose results go to their DM
 * alone. Apart from `routines`, so that nothing that reads an agent's
 * routines finds a person's words there: only `person-routine-store.ts` reads
 * the name and the instructions, each time by the person.
 */
export const personRoutines = pgTable(
  "person_routines",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    // Held to the assistant by the foreign key it is part of.
    agentKind: text("agent_kind").notNull().default("assistant"),
    // No foreign key: the record outlives the account.
    userId: uuid("user_id").notNull(),
    name: text().notNull(),
    instructions: text().notNull(),
    /** They hold a part of a draft that was hidden from the person. */
    hiddenFromWriter: boolean("hidden_from_writer").notNull().default(false),
    /** The same, of the name. */
    nameHiddenFromWriter: boolean("name_hidden_from_writer")
      .notNull()
      .default(false),
    /**
     * The login or Slack account the person last gave these instructions on,
     * by writing them or by starting them as they were shown. A draft, which
     * the assistant wrote, has none and never runs.
     */
    askedOn: jsonb("asked_on").$type<RequesterAuth>(),
    /** The routine a draft takes the place of once it is started. */
    replacesId: uuid("replaces_id").references(
      (): AnyPgColumn => personRoutines.id,
    ),
    /**
     * The Slack messages a draft goes with once one of them is deleted, each
     * as `requestsBehind` names it, and the session's turns that wrote it
     * (`draftedIn`), as a message may be put in Slack later. Null where the
     * words are their person's: written by them, or a draft they saved
     * changes to.
     */
    cameOf: text("came_of").array(),
    // Counts the saves, so one of an older read is refused.
    revision: integer().notNull().default(0),
    schedule: jsonb().$type<RoutineSchedule>().notNull(),
    timeZone: text("time_zone").$type<RoutineTimeZone>().notNull(),
    state: text().$type<StoredPersonRoutineState>().notNull(),
    pausedReason: text("paused_reason").$type<PersonRoutinePausedReason>(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    consecutiveMisses: integer("consecutive_misses").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "person_routines_assistant_fk",
      columns: [table.workspaceId, table.agentId, table.agentKind],
      foreignColumns: [agents.workspaceId, agents.id, agents.kind],
    }),
    index("person_routines_person_idx").on(table.agentId, table.userId),
    index("person_routines_draft_came_of_idx")
      .using("gin", table.cameOf)
      .where(sql`${table.state} = 'draft'`),
    index("person_routines_due_idx")
      .on(table.nextRunAt)
      .where(sql`${table.state} = 'on' AND ${table.nextRunAt} IS NOT NULL`),
    check(
      "person_routines_value_check",
      // A deleted one keeps no word of its person's.
      sql`${table.agentKind} = 'assistant' AND (${table.state} = 'deleted') = (${table.name} = '') AND (${table.state} = 'deleted') = (${table.instructions} = '') AND ${table.timeZone} <> '' AND ${table.consecutiveMisses} >= 0`,
    ),
    check(
      "person_routines_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(PERSON_ROUTINE_STATE_VALUES))}) AND (${table.state} = 'paused') = (${table.pausedReason} IS NOT NULL) AND (${table.pausedReason} IS NULL OR ${table.pausedReason} IN (${sql.raw(sqlList(PERSON_ROUTINE_PAUSED_REASON_VALUES))})) AND (${table.state} = 'deleted') = (${table.deletedAt} IS NOT NULL) AND (${table.state} IN ('draft', 'deleted') OR ${table.askedOn} IS NOT NULL) AND (${table.state} <> 'draft' OR (${table.askedOn} IS NULL AND ${table.nextRunAt} IS NULL))`,
    ),
  ],
);

/**
 * One scheduled time of a person's routine: run, or skipped with its reason.
 * One row per time, one `open` run per routine at most, and each run a session
 * of its own.
 */
export const personRoutineRuns = pgTable(
  "person_routine_runs",
  {
    id: uuid().primaryKey(),
    routineId: uuid("routine_id")
      .notNull()
      .references(() => personRoutines.id, { onDelete: "cascade" }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    state: text().$type<RoutineRunState>().notNull(),
    reason: text().$type<PersonRoutineRunReason>(),
    missedCount: integer("missed_count").notNull().default(0),
    sessionId: uuid("session_id").references(() => sessions.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    unique("person_routine_runs_scheduled_uniq").on(
      table.routineId,
      table.scheduledAt,
    ),
    uniqueIndex("person_routine_runs_open_uniq")
      .on(table.routineId)
      .where(sql`${table.state} = 'open'`),
    uniqueIndex("person_routine_runs_session_uniq")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    check(
      "person_routine_runs_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(ROUTINE_RUN_STATE_VALUES))}) AND (${table.state} = 'open') = (${table.endedAt} IS NULL)`,
    ),
    check(
      "person_routine_runs_reason_check",
      sql`(${table.state} IN ('skipped', 'failed')) = (${table.reason} IS NOT NULL) AND (${table.reason} IS NULL OR ${table.reason} IN (${sql.raw(sqlList(PERSON_ROUTINE_RUN_REASON_VALUES))})) AND (${table.reason} IS NOT DISTINCT FROM 'server_down') = (${table.missedCount} >= 1)`,
    ),
  ],
);
