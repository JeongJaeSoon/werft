import { SESSION_COUNT_EXACT_UP_TO } from "@werft-ai/contracts";
import type {
  ExecutionQueueHistoryRecord,
  PiledSessionFigure,
  SessionBudget,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  lt,
  not,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { executionQueueSamples, sessions, workerLaunches } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { lineCounts } from "./line-waits.ts";
import { publicStatusOfSessionIs } from "./pending-status.ts";
import { holdsExecutionSlot } from "./warm-launches.ts";

/** How long a minute's sample is kept: the span the operations graph draws. */
export const QUEUE_SAMPLE_KEEP_HOURS = 24;

/**
 * How old a sample of the session figures may be and still be read as one:
 * past it the figure reads null, shown as more than SESSION_COUNT_EXACT_UP_TO,
 * rather than a count the scheduler stopped refreshing.
 */
export const SESSION_FIGURE_SAMPLE_MAX_AGE_MINUTES = 5;

/**
 * Samples past their keep that one pass deletes. A backlog (the scheduler
 * stopped for a while, then came back) goes over several passes rather than
 * in one statement.
 */
export const QUEUE_SAMPLE_DELETE_BATCH = 500;

// Every owner's sessions as their lists show them, none cleaned up; `total`
// is all of them.
function piledSessions(db: Database, figure: PiledSessionFigure) {
  return and(
    not(sessionCleanedUp(sessions.id)),
    figure === "total" ? undefined : publicStatusOfSessionIs(db, figure),
  );
}

const SAMPLED: Record<PiledSessionFigure, SQLWrapper> = {
  idle: executionQueueSamples.sessionsIdle,
  failed: executionQueueSamples.sessionsFailed,
  stopped: executionQueueSamples.sessionsStopped,
  total: executionQueueSamples.sessionsTotal,
};

const piledColumns = <T>(column: (figure: PiledSessionFigure) => SQL<T>) => ({
  idle: column("idle"),
  failed: column("failed"),
  stopped: column("stopped"),
  total: column("total"),
});

/**
 * The installation's session figures, as three groups of columns for one
 * statement (InstallationSessionCounts once put together): the live ones
 * counted to the end (few, from the in-flight index and the open requests),
 * each piled-up one counted to one past what a read shows exactly, and the
 * last minute's full count of it.
 */
export function installationSessionCounts(db: Database) {
  const live = (status: "queued" | "running" | "needs_input") =>
    sql<number>`(SELECT count(*)::int FROM ${sessions} WHERE ${and(
      not(sessionCleanedUp(sessions.id)),
      publicStatusOfSessionIs(db, status),
    )})`.mapWith(Number);
  return {
    sessionsLive: {
      queued: live("queued"),
      running: live("running"),
      needsInput: live("needs_input"),
    },
    sessionsCounted: piledColumns((figure) =>
      sql<number>`(SELECT count(*)::int FROM (${db
        .select({ one: sql`1` })
        .from(sessions)
        .where(piledSessions(db, figure))
        .limit(SESSION_COUNT_EXACT_UP_TO + 1)}) AS counted)`.mapWith(Number),
    ),
    sessionsSampled: piledColumns((figure) =>
      sql<
        number | null
      >`(SELECT ${SAMPLED[figure]} FROM ${executionQueueSamples} WHERE ${SAMPLED[figure]} IS NOT NULL AND ${executionQueueSamples.minute} >= now() - make_interval(mins => ${SESSION_FIGURE_SAMPLE_MAX_AGE_MINUTES}) ORDER BY ${executionQueueSamples.minute} DESC LIMIT 1)`.mapWith(
        Number,
      ),
    ),
  };
}

/**
 * This minute's sample, unless a pass already wrote one, then the oldest
 * samples past their keep. The line is counted as `GET /v1/limits` counts
 * it, so the graph and the waiting figure agree.
 */
export async function recordQueueSample(
  db: Database,
  budget: SessionBudget,
  slotLimit: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    const minute = sql`date_trunc('minute', now())`;
    // Every pass gets here; the sessions are counted once a minute.
    const [taken] = await tx
      .select({ minute: executionQueueSamples.minute })
      .from(executionQueueSamples)
      .where(eq(executionQueueSamples.minute, minute));
    const [piled] = taken
      ? []
      : await tx
          .select({
            sessionsIdle: sql<number>`count(*) FILTER (WHERE ${publicStatusOfSessionIs(tx, "idle")})::int`,
            sessionsFailed: sql<number>`count(*) FILTER (WHERE ${publicStatusOfSessionIs(tx, "failed")})::int`,
            sessionsStopped: sql<number>`count(*) FILTER (WHERE ${publicStatusOfSessionIs(tx, "stopped")})::int`,
            sessionsTotal: sql<number>`count(*)::int`,
          })
          .from(sessions)
          .where(piledSessions(tx, "total"));
    if (piled) {
      await tx
        .insert(executionQueueSamples)
        .values({
          minute,
          sessionsInLine: lineCounts(tx, budget).sessionsInLine,
          executionSlotsUsed: sql`(SELECT count(*)::int FROM ${workerLaunches}
            WHERE ${holdsExecutionSlot()})`,
          executionSlotLimit: slotLimit,
          ...piled,
        })
        .onConflictDoNothing({ target: executionQueueSamples.minute });
    }
    await tx.delete(executionQueueSamples).where(
      inArray(
        executionQueueSamples.minute,
        tx
          .select({ minute: executionQueueSamples.minute })
          .from(executionQueueSamples)
          .where(
            lt(
              executionQueueSamples.minute,
              sql`now() - make_interval(hours => ${QUEUE_SAMPLE_KEEP_HOURS})`,
            ),
          )
          .orderBy(asc(executionQueueSamples.minute))
          .limit(QUEUE_SAMPLE_DELETE_BATCH),
      ),
    );
  });
}

/**
 * Every minute of the kept span up to the current one, oldest first; a
 * minute no pass wrote is null in each series, never filled in.
 */
export async function queueHistory(
  db: Database,
): Promise<ExecutionQueueHistoryRecord> {
  const rows = rowsOf<{
    minute: Date | string;
    sessions_in_line: number | null;
    execution_slots_used: number | null;
    execution_slot_limit: number | null;
  }>(
    await db.execute(sql`
      SELECT m.minute, s.sessions_in_line, s.execution_slots_used,
        s.execution_slot_limit
      FROM generate_series(
          date_trunc('minute', now())
            - make_interval(mins => ${QUEUE_SAMPLE_KEEP_HOURS * 60 - 1}),
          date_trunc('minute', now()),
          interval '1 minute'
        ) AS m(minute)
        LEFT JOIN ${executionQueueSamples} s ON s.minute = m.minute
      ORDER BY m.minute
    `),
  );
  const [first] = rows;
  if (first === undefined) throw new Error("The queue history read no row");
  const numberOrNull = (value: number | null) =>
    value === null ? null : Number(value);
  return {
    from: new Date(first.minute),
    sessionsInLine: rows.map((row) => numberOrNull(row.sessions_in_line)),
    executionSlotsUsed: rows.map((row) =>
      numberOrNull(row.execution_slots_used),
    ),
    executionSlotLimit: rows.map((row) =>
      numberOrNull(row.execution_slot_limit),
    ),
  };
}
