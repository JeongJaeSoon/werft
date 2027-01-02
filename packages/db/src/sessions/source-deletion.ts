import { randomUUID } from "node:crypto";
import {
  type AdmissionState,
  TURN_SOURCE_DELETED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  admissionBy,
  publicStatus,
  type SessionControl,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  OPEN_TURN_STATUSES,
  transactionWithBindingRetry,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { receipts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  controlClock,
  liveDrainer,
  lockSessionForControl,
} from "./control-locks.ts";
import { stopExecution, stoppedAdmission } from "./control-unit-of-work.ts";
import { drainOf, PAUSE } from "./drain.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { openPauseReceipt } from "./pause-control.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { cancelQueuedInput, stoppedBy } from "./queued-input.ts";
import { insertReceipt, systemReceipt } from "./receipt-writes.ts";
import { queuedTurnCount } from "./resume-control.ts";
import { recordEvent, recordStatus } from "./session-events.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { terminateAsSystem } from "./system-terminate.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

/** The surface's part: which sessions hold the message, and who is told. */
export type SourceDeletionParticipation = Pick<
  SessionSourceParticipation,
  "sessionHoldsSource"
> &
  ContinuationSources &
  OutsideStopParticipation & {
    /** Whether the session waits for something outside to go on (boolean). */
    hasOpenWait(session: "s"): SQL<boolean>;
  };

/** A deleted Slack message: the place a delete mark names. */
export type DeletedSource = {
  workspaceId: string;
  teamId: string;
  channelId: string;
  ts: string;
};

/**
 * Stops every session of the workspace that a turn ties to the deleted
 * message and that is not stopped for a deleted source yet, one transaction
 * each (stopOnDeletedSource). Run after the delete mark commits, and again
 * on its redelivery: a session already stopped is left alone. Returns the
 * sessions it stopped.
 */
export async function stopSessionsOnDeletedSource(
  db: Database,
  source: DeletedSource,
  surface: SourceDeletionParticipation,
  now: Date = new Date(),
): Promise<string[]> {
  const held = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT s.id::text AS id FROM sessions s
      WHERE s.workspace_id = ${source.workspaceId}::uuid
        AND s.source_deleted_at IS NULL
        AND s.admission_state <> 'closed'
        AND ${surface.sessionHoldsSource("s.id", source)}
      ORDER BY s.id`),
  );
  const stopped: string[] = [];
  for (const { id } of held) {
    if (
      (await stopOnDeletedSource(
        db,
        { sessionId: id, source, now },
        surface,
      )) !== null
    ) {
      stopped.push(id);
    }
  }
  return stopped;
}

/** Ends a session stopped on a deleted source; one not stopped so is left alone. */
export const endSourceDeletedSession = (
  db: Database,
  controls: Pick<SessionControl, "terminateAtomic">,
  sessionId: string,
): Promise<void> =>
  terminateAsSystem(db, controls, sessionId, {
    reason: TURN_SOURCE_DELETED_REASON,
    where: sql`source_deleted_at IS NOT NULL`,
  });

/**
 * Where a session goes when a source of one of its turns is deleted, from
 * where it is. A live worker drains as for a pause once the turn it holds is
 * interrupted, and the session settles paused. A park
 * becomes that plain pause, so no answer resumes it. Anything else keeps
 * its admission: nothing runs there, and source_deleted_at holds it, since
 * resume, start_fresh, retry_restore, a message, a claim and a turn's
 * delivery all refuse while it is set. So is a legacy pod binding, which
 * has no drain, and a closing session: its turn is cut and nothing it holds
 * reaches out, and it closes as it was asked to. Closed is left as it is.
 */
export function sourceDeletedTransition(session: {
  admissionState: AdmissionState;
  pauseReason: string | null;
  legacy: boolean;
  bound: boolean;
  drainer: boolean;
}): { into: AdmissionState; pauseReceipt: "open" | "settled" | null } | null {
  const from = session.admissionState;
  if (from === "closed") return null;
  if (session.legacy) return { into: from, pauseReceipt: null };
  if (session.pauseReason === "awaiting_input") {
    // The park's receipt is superseded by a pause the worker drains; a
    // paused park has no receipt open.
    return { into: from, pauseReceipt: from === "pausing" ? "open" : null };
  }
  // A resume runs no turn until its worker reports ready, so there is
  // nothing to finish: it stops as a terminate stops it, and the resume's
  // receipt is superseded.
  if (from === "resuming") {
    return { into: session.bound ? "stopping" : "stopped", pauseReceipt: null };
  }
  if (from !== "active") return { into: from, pauseReceipt: null };
  if (session.drainer) return { into: "pausing", pauseReceipt: "open" };
  // A binding with no worker draining it gets the stop intent and settles
  // paused once its execution is seen gone, as a person's pause does.
  return session.bound
    ? { into: "pausing", pauseReceipt: "open" }
    : { into: "paused", pauseReceipt: "settled" };
}

/**
 * Stops one session for a deleted source (sourceDeletedTransition),
 * interrupting the turn that runs and cancelling those that wait, and records
 * why: the `source_deleted` system event names the message, and a status
 * event the admission it moved to. No turn is queued in it from then on: an
 * input is refused, and whatever carries a turn on by itself asks for an
 * active session or a park, which this is not. Its thread is told when
 * something was still to come of it. Null when the session was gone, ended,
 * or stopped for a deleted source already.
 */
export function stopOnDeletedSource(
  db: Database,
  input: { sessionId: string; source: DeletedSource; now: Date },
  surface: SourceDeletionParticipation,
): Promise<AdmissionState | null> {
  const startedAt = Date.now();
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const session = await lockSessionForControl(tx, {
      sessionId: input.sessionId,
      attempt,
    });
    if (!session || session.sourceDeletedAt !== null) return null;
    const drainer =
      session.admissionState === "active"
        ? await liveDrainer(tx, session.executionId)
        : undefined;
    const transition = sourceDeletedTransition({
      admissionState: session.admissionState,
      pauseReason: session.pauseReason,
      legacy: session.executionId === null && session.podId !== null,
      bound: session.executionId !== null,
      drainer: drainer !== undefined,
    });
    if (transition === null) return null;
    const now = controlClock(input.now, startedAt);
    const { into } = transition;
    const unfinished = await tx
      .select({
        id: turns.id,
        sequence: turns.sequence,
        status: turns.status,
        attemptId: turns.attemptId,
      })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, session.id),
          inArray(turns.status, UNFINISHED_TURN_STATUSES),
        ),
      )
      .orderBy(asc(turns.sequence));
    for (const turn of unfinished) {
      if (
        turn.attemptId === null ||
        !OPEN_TURN_STATUSES.includes(turn.status) ||
        (await turnInterruptPending(tx, turn.id))
      ) {
        continue;
      }
      await interruptTurn(
        tx,
        {
          session,
          turn,
          principal: {},
          ownerId: session.ownerId,
          actor: null,
          at: await dbNow(tx),
          reason: TURN_SOURCE_DELETED_REASON,
        },
        surface,
      );
    }
    const [waits] = rowsOf<{ open: boolean }>(
      await tx.execute(sql`
        SELECT ${surface.hasOpenWait("s")} AS open
        FROM sessions s WHERE s.id = ${session.id}::uuid`),
    );
    // The thread hears of a close as a close, not of a second stop.
    if (
      session.admissionState !== "closing" &&
      (unfinished.length > 0 ||
        session.pauseReason === "awaiting_input" ||
        waits?.open)
    ) {
      await surface.stoppedOutside(tx, {
        sessionId: session.id,
        kind: "source_deleted",
        actorUserId: null,
        key: session.id,
      });
    }
    const stopped =
      session.admissionState === "resuming"
        ? await stopExecution(tx, session, { now, by: "source deletion" })
        : null;
    if (stopped === null) {
      await cancelQueuedInput(tx, {
        sessionId: session.id,
        now,
        ...stoppedBy("source deletion"),
      });
    }
    // Nothing is left to run in a session that only waited to.
    const status = session.status === "queued" ? "idle" : session.status;
    // With no turn to end, a drain would only wait for what the last one left
    // running. The session never runs again: the execution goes, and that
    // with it.
    const stopIntent =
      drainOf(into) !== undefined &&
      ((session.admissionState === "active" && drainer === undefined) ||
        unfinished.every(({ attemptId }) => attemptId === null));
    if (stopIntent && session.executionId !== null) {
      // As pauseAtomic writes it for a binding nothing drains; the launch
      // row is locked (lockSessionForControl).
      await tx.execute(sql`
        UPDATE executions SET desired_state = 'terminated'
        WHERE id = ${session.executionId}`);
      await tx.execute(sql`
        UPDATE worker_launches SET replacement_reason = NULL
        WHERE execution_id = ${session.executionId}`);
    }
    if (session.pauseReason === "awaiting_input" && into === "pausing") {
      await tx
        .update(receipts)
        .set({
          status: "failed",
          error: {
            code: "CONTROL_SUPERSEDED",
            message: "superseded by a deleted source before the park completed",
          },
          updatedAt: now,
        })
        .where(openPauseReceipt(session.id));
    }
    await tx
      .update(sessions)
      .set({
        revision: sql`${sessions.revision} + 1`,
        ...(stopIntent || stopped !== null
          ? { leaseEpoch: sql`${sessions.leaseEpoch} + 1` }
          : {}),
        ...(stopped === null
          ? {
              // Every other `into` is where the session is already.
              ...(into === "pausing" || into === "paused"
                ? admissionBy(into, "source_deleted")
                : {}),
              status,
            }
          : stoppedAdmission(session, stopped.pendingKill)),
        pauseReason: null,
        sourceDeletedAt: now,
        updatedAt: now,
      })
      .where(sql`${sessions.id} = ${session.id}`);
    if (transition.pauseReceipt !== null) {
      // The platform's pause, as openSystemPark writes its own: no person
      // asked, so the receipt has no actor. pendingControl hands the
      // draining worker a pause, never a park, now that pause_reason is
      // clear.
      const settled = transition.pauseReceipt === "settled";
      await insertReceipt(
        tx,
        systemReceipt({
          id: randomUUID(),
          ownerId: session.ownerId,
          actor: null,
          requestId: null,
          operation: PAUSE,
          targetRef: {
            session_id: session.id,
            turn_id: null,
            request_id: null,
          },
          status: settled ? "succeeded" : "accepted",
          result: settled
            ? {
                resulting_admission_state: "paused",
                checkpoint_revision:
                  session.checkpointFallbackRevision ??
                  session.checkpointRevision,
                queued_turn_count: await queuedTurnCount(tx, session.id),
              }
            : null,
          createdAt: sql`clock_timestamp()`,
          updatedAt: sql`clock_timestamp()`,
        }),
      );
    }
    if (into !== session.admissionState) {
      await recordStatus(tx, {
        sessionId: session.id,
        phase: publicStatus(
          into === "stopped" ? "stopped" : status,
          await awaitingInputAt(tx, session.id, await dbNow(tx)),
        ),
        extra: { admission_state: into, reason: TURN_SOURCE_DELETED_REASON },
        turnRowId: null,
        now,
      });
    }
    await recordEvent(tx, {
      sessionId: session.id,
      type: "system",
      payload: {
        type: "system",
        subtype: TURN_SOURCE_DELETED_REASON,
        source: {
          team_id: input.source.teamId,
          channel_id: input.source.channelId,
          ts: input.source.ts,
        },
        from_admission_state: session.admissionState,
        admission_state: into,
      },
      turnRowId: null,
      now,
    });
    return into;
  });
}
