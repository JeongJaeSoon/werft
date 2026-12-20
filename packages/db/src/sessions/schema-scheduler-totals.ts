import { WORKER_START_KINDS, type WorkerStartKind } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";

// One row per minute a scheduling pass ran, on the database's clock: a
// minute with no row is a minute no pass finished.
export const executionQueueSamples = pgTable("execution_queue_samples", {
  minute: timestamp({ withTimezone: true }).primaryKey(),
  sessionsInLine: integer("sessions_in_line").notNull(),
  executionSlotsUsed: integer("execution_slots_used").notNull(),
  executionSlotLimit: integer("execution_slot_limit").notNull(),
  // Every owner's sessions not cleaned up, counted to the end: what the
  // installation's figures show once they pass what a read counts at once.
  // Null in a minute an older image sampled.
  sessionsIdle: integer("sessions_idle"),
  sessionsFailed: integer("sessions_failed"),
  sessionsStopped: integer("sessions_stopped"),
  sessionsTotal: integer("sessions_total"),
});

// The scheduler's passes summed since the first, one row (id always true):
// each pass that ran under the lock adds itself at its end, and the metrics
// role reads the row at a scrape. `duration_le[i]` counts the passes within
// SCHEDULER_PASS_DURATION_BUCKETS[i] seconds.
export const schedulerPassTotals = pgTable(
  "scheduler_pass_totals",
  {
    id: boolean().primaryKey().default(true),
    completed: bigint({ mode: "number" }).notNull(),
    more: bigint({ mode: "number" }).notNull(),
    failed: bigint({ mode: "number" }).notNull().default(0),
    durationSeconds: doublePrecision("duration_seconds").notNull(),
    durationLe: bigint("duration_le", { mode: "number" }).array().notNull(),
    launches: bigint({ mode: "number" }).notNull(),
    reconciled: bigint({ mode: "number" }).notNull(),
    idleStops: bigint("idle_stops", { mode: "number" }).notNull(),
    workspacesScanned: bigint("workspaces_scanned", {
      mode: "number",
    }).notNull(),
    reconcileSeconds: doublePrecision("reconcile_seconds").notNull(),
    makeRoomSeconds: doublePrecision("make_room_seconds").notNull(),
    fillSeconds: doublePrecision("fill_seconds").notNull(),
    workspacesSeconds: doublePrecision("workspaces_seconds").notNull(),
    lastPassEndAt: timestamp("last_pass_end_at", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    check("scheduler_pass_totals_single_row_check", sql`${table.id}`),
  ],
);

// Worker startups summed since the first, one row per start kind seen: each
// worker's startup report adds itself, and the metrics role reads the rows
// at a scrape. `<phase>_le[i]` counts the startups within
// WORKER_STARTUP_BUCKETS[i] seconds. `launch` (slot reserved to the claim,
// both on the database clock) has its own count: a launch row that is gone
// or a claim stamped before its slot adds no launch time.
export const workerStartupTotals = pgTable(
  "worker_startup_totals",
  {
    startKind: text("start_kind").$type<WorkerStartKind>().primaryKey(),
    startups: bigint({ mode: "number" }).notNull(),
    launchCount: bigint("launch_count", { mode: "number" }).notNull(),
    launchSeconds: doublePrecision("launch_seconds").notNull(),
    launchLe: bigint("launch_le", { mode: "number" }).array().notNull(),
    workspaceSeconds: doublePrecision("workspace_seconds").notNull(),
    workspaceLe: bigint("workspace_le", { mode: "number" }).array().notNull(),
    engineSeconds: doublePrecision("engine_seconds").notNull(),
    engineLe: bigint("engine_le", { mode: "number" }).array().notNull(),
  },
  (table) => [
    check(
      "worker_startup_totals_start_kind_check",
      sql`${table.startKind} IN (${sqlLiterals(WORKER_START_KINDS)})`,
    ),
  ],
);
