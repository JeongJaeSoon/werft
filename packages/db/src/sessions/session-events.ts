import {
  CUT_OFF_TURN_REASONS,
  type InputWaitEventData,
  inputWaitEventDataSchema,
  type SessionEventName,
  type StatusEventPhase,
  sessionEventPayloadSchema,
} from "@werft-ai/contracts";
import { IN_FLIGHT_STATUSES, publicStatus } from "@werft-ai/platform";
import { and, desc, eq, lt, notExists, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { notifyAfterCommit } from "../commit-notices.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  events,
  sessionEventArchives,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import type { ControlStageMeasure } from "./control-locks.ts";
import { restsOnDenial, sessionRests } from "./denial-rest.ts";
import { actionableOfSession, awaitingInputAt } from "./pending-status.ts";
import { wakeScheduler } from "./scheduler-wake.ts";

/**
 * The `occurred_at` readers see on the session's last event, or on the last
 * one before `beforeId`. Each writer stamps its own clock — the worker when
 * it publishes, the control plane when it commits — and a worker frame held
 * behind its turn's finalize is stored after a status stamped later, so every
 * write is raised to at least this: in id order the times never go back.
 */
export async function streamClock(
  tx: Database,
  sessionId: string,
  beforeId?: number,
): Promise<Date | null> {
  const [row] = await tx
    .select({
      // Rounded up: readers round a sub-millisecond created_at to the
      // nearest millisecond, and a truncated floor could sit below it.
      epochMs: sql<string>`ceil(extract(epoch FROM coalesce(${events.occurredAt}, ${events.createdAt})) * 1000)::text`,
    })
    .from(events)
    .where(
      beforeId === undefined
        ? eq(events.sessionId, sessionId)
        : and(eq(events.sessionId, sessionId), lt(events.id, beforeId)),
    )
    .orderBy(desc(events.id))
    .limit(1);
  if (row) return new Date(Number(row.epochMs));
  // No stored row before it: the last one is the archived chunks' newest.
  const [archived] = await tx
    .select({
      epochMs: sql<string>`ceil(extract(epoch FROM ${sessionEventArchives.lastOccurredAt}) * 1000)::text`,
    })
    .from(sessionEventArchives)
    .where(
      beforeId === undefined
        ? eq(sessionEventArchives.sessionId, sessionId)
        : and(
            eq(sessionEventArchives.sessionId, sessionId),
            lt(sessionEventArchives.throughId, beforeId),
          ),
    )
    .orderBy(desc(sessionEventArchives.fromId))
    .limit(1);
  return archived ? new Date(Number(archived.epochMs)) : null;
}

export function notBefore(at: Date, floor: Date | null): Date {
  return floor !== null && floor.getTime() > at.getTime() ? floor : at;
}

// A server-side write to the session's event stream. The caller holds the
// session row FOR UPDATE, as every events writer must: ids are
// taken at insert, so two writers racing without it could commit out of the
// order readers see. Like every other writer, it holds the payload to the
// public event contract before storing it: the reader parses each row with
// the same schema, and a row it cannot parse is lost to every client.
export async function recordEvent(
  tx: Database,
  input: {
    sessionId: string;
    type: SessionEventName;
    payload: Record<string, unknown>;
    turnRowId: number | null;
    attemptId?: string;
    measure?: ControlStageMeasure;
    now: Date;
  },
) {
  const measure = input.measure ?? (async (_stage, work) => work());
  const checked = sessionEventPayloadSchema.parse({
    event: input.type,
    data: input.payload,
  });
  const occurredAt = notBefore(
    input.now,
    await streamClock(tx, input.sessionId),
  );
  await measure("insert_status_event_ms", () =>
    tx.insert(events).values({
      sessionId: input.sessionId,
      type: checked.event,
      payload: checked.data,
      turnId: input.turnRowId,
      // No source_sequence: that numbering is the worker's own stream.
      attemptId: input.attemptId ?? null,
      occurredAt,
    }),
  );
  await measure("notify_status_event_ms", () =>
    notifyAfterCommit(tx, "session_events", input.sessionId),
  );
}

/**
 * The `input_wait` system record of a stage the wait reached without its
 * worker. Nothing is written for no requests.
 */
export async function recordInputWaitStage(
  tx: Database,
  input: {
    sessionId: string;
    stage: InputWaitEventData["stage"];
    requestIds: string[];
    turnRowId: number | null;
    now: Date;
  },
) {
  if (input.requestIds.length === 0) return;
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: inputWaitEventDataSchema.parse({
      type: "system",
      subtype: "input_wait",
      stage: input.stage,
      request_ids: input.requestIds,
    }),
    turnRowId: input.turnRowId,
    now: input.now,
  });
}

/**
 * A status event from the control plane. It also records whether the stream
 * now says the session is waiting for input, which is what later writes and
 * the reconciler compare against to announce the end of that wait once.
 */
export async function recordStatus(
  tx: Database,
  input: {
    sessionId: string;
    phase: StatusEventPhase;
    extra?: Record<string, unknown>;
    measure?: ControlStageMeasure;
    turnRowId: number | null;
    now: Date;
  },
) {
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "status",
    payload: { phase: input.phase, ...input.extra },
    turnRowId: input.turnRowId,
    ...(input.measure ? { measure: input.measure } : {}),
    now: input.now,
  });
  const measure = input.measure ?? (async (_stage, work) => work());
  await measure("update_wait_announcement_ms", () =>
    tx
      .update(sessions)
      .set({ inputAnnounced: input.phase === "needs_input" })
      .where(eq(sessions.id, input.sessionId)),
  );
}

/**
 * What a statement's `sessions` row reads as while it takes input (admission
 * `active`), by its turns alone: running, else queued, else failed when the
 * last turn that ran failed, else idle. Who stopped a turn, or that it was
 * cut off, is that turn's to say; one cancelled before it ran is not the last,
 * and what a rest on a denial holds back is not queued to run.
 */
export const STATUS_OF_TURNS = sql<
  "running" | "queued" | "failed" | "idle"
>`(CASE
  WHEN EXISTS (SELECT 1 FROM ${turns} t WHERE t.session_id = ${sessions}.id
    AND t.status IN (${sqlLiterals(IN_FLIGHT_STATUSES)})) THEN 'running'
  WHEN EXISTS (SELECT 1 FROM ${turns} t WHERE t.session_id = ${sessions}.id
    AND t.status = 'queued')
    AND NOT ${restsOnDenial(sql`${sessions}.id`)} THEN 'queued'
  WHEN (SELECT t.status = 'failed' AND (t.terminal_reason IS NULL
      OR t.terminal_reason NOT IN (${sqlLiterals(CUT_OFF_TURN_REASONS)}))
    FROM ${turns} t
    WHERE t.session_id = ${sessions}.id
      AND t.status NOT IN ('cancelled', 'queued')
    ORDER BY t.sequence DESC LIMIT 1) THEN 'failed'
  ELSE 'idle' END)::session_status`;

/**
 * After a write that queued, ended or cancelled turns: a session that takes
 * input reads as its turns say, the stream says so once, and with nothing
 * left to run no worker is asked for. Any other admission keeps the status
 * its own writer gave it, and so does a session that failed for want of its
 * model: what waits there runs with the next input, which asks for a worker.
 */
export async function settleStatus(
  tx: Database,
  input: { sessionId: string; now: Date; turnRowId?: number },
): Promise<void> {
  const [settled] = await tx
    .update(sessions)
    .set({ status: STATUS_OF_TURNS })
    .where(
      and(
        eq(sessions.id, input.sessionId),
        eq(sessions.admissionState, "active"),
        sql`${sessions.status} IS DISTINCT FROM ${STATUS_OF_TURNS}`,
        sql`NOT (${sessions.status} = 'failed' AND ${STATUS_OF_TURNS} = 'queued'
          AND ${sessions.executionId} IS NULL AND ${sessions.podId} IS NULL
          AND NOT EXISTS (SELECT 1 FROM ${unassignedSessions} u
            WHERE u.session_id = ${sessions}.id))`,
      ),
    )
    .returning({ status: sessions.status });
  if (settled === undefined) return;
  if (settled.status === "idle" || settled.status === "failed") {
    await tx
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, input.sessionId));
  }
  await recordStatus(tx, {
    sessionId: input.sessionId,
    phase: publicStatus(
      settled.status,
      await awaitingInputAt(tx, input.sessionId, await dbNow(tx)),
    ),
    turnRowId: input.turnRowId ?? null,
    now: input.now,
  });
}

/**
 * Every way back to taking input: the admission, the status its turns say and
 * what else the way back writes, in one update. The caller tells the stream,
 * with why, and reads the returned status there.
 */
export async function takeInputAgain(
  tx: Database,
  sessionId: string,
  also: PgUpdateSetSource<typeof sessions>,
) {
  const [session] = await tx
    .update(sessions)
    .set({ ...also, admissionState: "active", status: STATUS_OF_TURNS })
    .where(eq(sessions.id, sessionId))
    .returning({ status: sessions.status });
  if (!session) throw new Error(`Session ${sessionId} is gone`);
  return session.status;
}

/**
 * Puts a session that admits work again back in line for a worker when it
 * has input waiting, in its partition; the row may still be there from before,
 * in which case it is re-dated. With nothing queued, or nothing a rest on a
 * denial lets run, a leftover signal would launch a worker with no input, so
 * it goes; the next message re-signals.
 */
export async function signalQueuedInput(
  tx: Database,
  session: Pick<typeof sessions.$inferSelect, "id" | "partition">,
  queued: number,
  now: Date,
) {
  if (queued === 0 || (await sessionRests(tx, session.id))) {
    await tx
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, session.id));
    return;
  }
  await tx
    .insert(unassignedSessions)
    .values({
      sessionId: session.id,
      signaledAt: now,
      partition: session.partition,
    })
    .onConflictDoUpdate({
      target: unassignedSessions.sessionId,
      set: { signaledAt: now, partition: session.partition },
    });
  await wakeScheduler(tx, "queued");
}

/**
 * Sessions that take input and read as something their turns do not say: rows
 * a release before `settleStatus` left, or writes while an upgrade runs both.
 */
export async function settleStaleStatuses(
  db: Database,
  options: {
    limit: number;
    dryRun: boolean;
    /** One session's failure is told here; the others are still settled. */
    onError: (sessionId: string, error: unknown) => void;
  },
): Promise<string[]> {
  const stale = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id FROM (
        SELECT s.id FROM ${turns} t JOIN ${sessions} s ON s.id = t.session_id
        WHERE t.status = 'queued'
          AND s.admission_state = 'active' AND s.status = 'idle'
          AND NOT ${restsOnDenial(sql.raw("s.id"))}
        UNION
        SELECT s.id FROM ${sessions} s
        WHERE s.admission_state = 'active' AND (s.status = 'stopped'
          OR (s.status = 'queued' AND NOT EXISTS (SELECT 1 FROM ${turns} t
            WHERE t.session_id = s.id AND t.status = 'queued')))
      ) stale
      LIMIT ${options.limit}`),
  ).map((row) => row.id);
  if (options.dryRun) return stale;
  const settled: string[] = [];
  for (const sessionId of stale) {
    try {
      await db.transaction(async (tx) => {
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .for("update");
        await settleStatus(tx, { sessionId, now: await dbNow(tx) });
      });
      settled.push(sessionId);
    } catch (error) {
      options.onError(sessionId, error);
    }
  }
  return settled;
}

/**
 * Read before a write that can close requests: true when the stream says
 * the session is waiting and it still is at `at`. Only a wait both
 * announced and real is one whose end this write may announce; a wait that
 * already lapsed with no write is the reconciler's to report.
 */
export async function inputWaitBefore(
  tx: Database,
  session: { id: string; inputAnnounced: boolean },
  at: Date,
): Promise<boolean> {
  return session.inputAnnounced && (await awaitingInputAt(tx, session.id, at));
}

/**
 * After that write, at the same instant: if the wait ended here, say so
 * once with the status the session now reads as.
 */
export async function announceInputWaitEnded(
  tx: Database,
  input: {
    sessionId: string;
    waitingBefore: boolean;
    turnRowId: number | null;
    at: Date;
  },
) {
  if (!input.waitingBefore) return;
  if (await awaitingInputAt(tx, input.sessionId, input.at)) return;
  const [session] = await tx
    .select({ status: sessions.status })
    .from(sessions)
    .where(eq(sessions.id, input.sessionId))
    .limit(1);
  if (!session) return;
  await recordStatus(tx, {
    sessionId: input.sessionId,
    phase: publicStatus(session.status, false),
    turnRowId: input.turnRowId,
    now: input.at,
  });
}

export type AnnouncedInputReturn = { sessionId: string; phase: string };

/**
 * Waits that ended with nothing written: a request expired, or the attempt
 * that asked lost the session, or a close or a gone execution closed the
 * requests along with the session's own status. The stream still says
 * needs_input; this says what the session reads as now. Judged again under
 * the session lock, on the database clock, so a wait an answer or a new
 * question already reported is left alone.
 */
export async function announceLapsedInputWaits(
  db: Database,
  options: { limit: number; dryRun: boolean },
): Promise<AnnouncedInputReturn[]> {
  const candidates = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.inputAnnounced, true),
        notExists(actionableOfSession(db)),
      ),
    )
    .limit(options.limit);
  const announced: AnnouncedInputReturn[] = [];
  for (const candidate of candidates) {
    const result = await db.transaction(async (tx) => {
      const [session] = await tx
        .select({
          id: sessions.id,
          status: sessions.status,
          inputAnnounced: sessions.inputAnnounced,
        })
        .from(sessions)
        .where(eq(sessions.id, candidate.id))
        .limit(1)
        .for("update");
      if (!session?.inputAnnounced) return null;
      const at = await dbNow(tx);
      if (await awaitingInputAt(tx, session.id, at)) return null;
      const phase = publicStatus(session.status, false);
      if (!options.dryRun) {
        await recordStatus(tx, {
          sessionId: session.id,
          phase,
          turnRowId: null,
          now: at,
        });
      }
      return { sessionId: session.id, phase };
    });
    if (result !== null) announced.push(result);
  }
  return announced;
}
