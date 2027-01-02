import {
  type CheckpointBlockReason,
  receiptActorSchema,
  STOP_UNEXPLAINED_FIELD,
  STOPPED_BY_PERSON_FIELD,
  stoppedBackgroundCommands,
  stoppedForPause,
  stoppedForSeatHandover,
  stoppedForWorkerChange,
} from "@werft-ai/contracts";
import {
  and,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { controlIntents, receipts, sessions, turns } from "../schema.ts";
import type { Fenced } from "./fence.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { type SessionAlias, sessionAlias } from "./session-fragments.ts";

// A turn may end and leave work running behind it. An interrupt of that turn
// is then a stop of the work: it stays open, though the turn has ended, until
// the worker is seen to run none any more.

/**
 * How long the worker is told of one. Past it the work goes on as if nobody
 * had asked, and may be asked to stop again.
 */
const TOLD_MS = 120_000;

/** Why a save fails only once nothing runs behind the turn any more. */
export const REFUSED_WHEN_QUIET: readonly CheckpointBlockReason[] = [
  "publish_failed",
  "transcript_part_too_large",
  "transcript_too_large",
  "workspace_too_large",
];

const ofEndedTurn = (db: Database) =>
  exists(
    db
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.id, controlIntents.targetTurnId),
          isNotNull(turns.endedAt),
        ),
      ),
  );

const askedLately = () => gt(controlIntents.issuedAt, fromDbNow(-TOLD_MS));

/**
 * Whether an open interrupt stops background work and its worker is still
 * told: until that ends it is not answered `unknown`.
 */
export const stillTold = (db: Database) => and(askedLately(), ofEndedTurn(db));

/** The open stops of what runs behind the ended turns of the attempt. */
const openStops = (db: Database, attemptId: string | SQL) =>
  and(
    eq(controlIntents.attemptId, attemptId),
    eq(controlIntents.kind, "interrupt"),
    isNull(controlIntents.settledAt),
    ofEndedTurn(db),
  );

/** Whether the worker of the attempt is to stop what runs behind its turn. */
export async function backgroundStopAsked(
  db: Database,
  attemptId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: controlIntents.id })
    .from(controlIntents)
    .where(and(openStops(db, attemptId), askedLately()))
    .limit(1);
  return row !== undefined;
}

/**
 * What to store beside those of a worker's new events that say it stopped its
 * background work, where the worker is not told why: a person had it stopped
 * (one of an older release takes that for a seat handover), whoever asked for
 * the work may not ask any more, or its pause ends the session.
 */
export async function stopMarks<E extends { data: unknown }>(
  db: Database,
  { attempt, session }: Extract<Fenced, { outcome: "ok" }>,
  events: readonly E[],
): Promise<ReadonlyMap<E, Readonly<Record<string, true>>>> {
  const marks = new Map<E, Readonly<Record<string, true>>>();
  for (const event of events) {
    const { data } = event;
    if (stoppedBackgroundCommands(data) === null) continue;
    if (
      stoppedForSeatHandover(data) &&
      (await backgroundStopAsked(db, attempt.id))
    ) {
      marks.set(event, { [STOPPED_BY_PERSON_FIELD]: true });
    } else if (
      (stoppedForWorkerChange(data) && attempt.stopAskedAt !== null) ||
      (stoppedForPause(data) && session.admissionState === "closing")
    ) {
      marks.set(event, { [STOP_UNEXPLAINED_FIELD]: true });
    }
  }
  return marks;
}

/**
 * Over a row of sessions: the ended turn whose work still runs behind it, on
 * the worker the session has now, as `read` tells of turn `t`. Null when none
 * does, and while a turn is open: a stop of that one ends both.
 */
const leftRunning = (s: SessionAlias, read: SQL) => sql`(
  SELECT CASE WHEN t.ended_at IS NOT NULL THEN ${read} END
  FROM turns t JOIN attempts a ON a.id = t.attempt_id
  WHERE ${s}.admission_state = 'active'
    AND ${s}.checkpoint_pending_reason = 'background_writer'
    AND t.session_id = ${s}.id
    AND t.attempt_id = ${s}.checkpoint_pending_attempt_id
    AND a.execution_id = ${s}.execution_id
  ORDER BY t.sequence DESC LIMIT 1)`;

export const worksInBackground = (s: SessionAlias) =>
  sql<boolean>`(${leftRunning(s, sql`t.sequence`)} IS NOT NULL)`;

/** The same for a count over many: only a session whose worker is up can. */
export const upInBackground = (s: SessionAlias) => sql<boolean>`(${s}.id IN (
    SELECT up.session_id FROM worker_launches wl
    JOIN attempts up ON up.id = wl.claimed_attempt_id
    WHERE wl.slot_released_at IS NULL)
  AND ${worksInBackground(s)})`;

export type BackgroundWork = { turn_id: string; stopping: boolean };

/** That turn, and whether its work was asked to stop. */
export const backgroundWork = (db: Database, s: SessionAlias) =>
  sql<BackgroundWork | null>`${leftRunning(
    s,
    sql`jsonb_build_object('turn_id', t.sequence::text, 'stopping', ${exists(
      db
        .select({ id: controlIntents.id })
        .from(controlIntents)
        .where(and(openStops(db, sql`t.attempt_id`), askedLately())),
    )})`,
  )}`;

export async function backgroundWorkOf(
  db: Database,
  session: { id: string },
): Promise<BackgroundWork | null> {
  const [row] = await db
    .select({ work: backgroundWork(db, sessionAlias("sessions")) })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  return row?.work ?? null;
}

/**
 * Settles the stops of what ran behind the attempt's ended turns, once none of
 * it runs: the worker saved, could not for another reason than that work, or
 * is gone. The session's thread is told only now that it stopped. A receipt
 * past its deadline stays unknown: the work may have ended by itself since.
 */
export async function settleBackgroundStops(
  tx: Database,
  told: OutsideStopParticipation,
  { attemptId, at }: { attemptId: string; at: Date },
): Promise<void> {
  const settled = await tx
    .update(controlIntents)
    .set({ settledAt: at })
    .where(openStops(tx, attemptId))
    .returning({
      receiptId: controlIntents.receiptId,
      turnRowId: controlIntents.targetTurnId,
      sessionId: controlIntents.sessionId,
    });
  for (const { receiptId, turnRowId, sessionId } of settled) {
    if (turnRowId === null) continue;
    const [turn] = await tx
      .select({ sequence: turns.sequence, status: turns.status })
      .from(turns)
      .where(eq(turns.id, turnRowId));
    const [stopped] = await tx
      .update(receipts)
      .set({
        status: "succeeded",
        result: {
          turn_id: String(turn?.sequence),
          terminal: turn?.status,
          no_op: false,
        },
        updatedAt: at,
      })
      .where(and(eq(receipts.id, receiptId), eq(receipts.status, "accepted")))
      .returning({ actor: receipts.actor });
    if (stopped === undefined) continue;
    const by = receiptActorSchema.safeParse(stopped.actor);
    await told.stoppedOutside(tx, {
      sessionId,
      kind: "interrupted",
      actorUserId: by.data?.actor_user_id ?? null,
      key: `turn:${turnRowId}`,
    });
  }
}
