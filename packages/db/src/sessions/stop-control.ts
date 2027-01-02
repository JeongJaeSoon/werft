import { randomUUID } from "node:crypto";
import { TURN_CODE_CHANNEL_ARCHIVED_REASON } from "@werft-ai/contracts";
import {
  receiptActorOf,
  type SessionStops,
  type StopQueuedInput,
  type StopQueuedResult,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  max,
  sql,
} from "drizzle-orm";
import { lockSessionWriter } from "../access-control/index.ts";
import {
  OPEN_TURN_STATUSES,
  transactionWithBindingRetry,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessionStops, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { backgroundWorkOf } from "./background-stop.ts";
import { requestContextRestart } from "./context-restart.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { messageGoesOnFromSave } from "./cut-turn-wait.ts";
import type { SessionStopParticipation } from "./emergency-stop.ts";
import type {
  AccountWaitsParticipation,
  ClosedWorkParticipation,
  HandingSessionParticipation,
  RemindersParticipation,
} from "./handed-participation.ts";
import { interruptTurn } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import { cancelParkedRequests } from "./pending-requests.ts";
import { askedAsTurn, cancelQueuedInput } from "./queued-input.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";
import { closeSessionRow, resumableFromStopped } from "./recovery-control.ts";
import { goOnFromSave } from "./saved-point.ts";
import {
  announceInputWaitEnded,
  inputWaitBefore,
  recordEvent,
  recordStatus,
  settleStatus,
} from "./session-events.ts";
import { heldFor } from "./session-rest.ts";
import { settleRest } from "./taken-along.ts";
import { recordTaskClosedReason } from "./task-fields.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";
import { unsavedAtRestart } from "./workspace-volume.ts";

/** Who closed it, on the session_closed event and the status event. */
export const STOP_BEFORE_START = "stop_before_start";

/**
 * How a turn ends whose requester, who may not control the session, stopped
 * the work: their input taken back, not the session's work stopped.
 */
export const OWN_INPUT_STOPPED_REASON = "own_input_stopped";

/** How a turn a wait woke ends when the wait is turned off before it ran. */
export const WAIT_TURNED_OFF_REASON = "wait_turned_off";

/**
 * Cancels the turns the wait woke in the session that have not started; no
 * other's. Under the session's lock, which a turn is handed out under: one is
 * cancelled here or runs, never both.
 */
export const cancelTurnsOfWait = (
  tx: Database,
  { waitId, ...at }: { sessionId: string; waitId: string; now: Date },
) =>
  cancelQueuedInput(tx, {
    ...at,
    terminalReason: WAIT_TURNED_OFF_REASON,
    error: {
      code: "CONTROL_SUPERSEDED",
      message: "the wait that woke it was turned off before it ran",
    },
    inputOnly: true,
    wokenBy: waitId,
  });

/**
 * Of the session's stops whose key is `keyPrefix` and then a Slack ts, the
 * latest ts after `after` that reached what `writer` had waiting; null for
 * none.
 */
export async function stopKeyedAfter(
  tx: Database,
  input: {
    sessionId: string;
    keyPrefix: string;
    after: string;
    writer: { teamId: string; slackUserId: string };
  },
): Promise<string | null> {
  const ts = sql`substr(s.idempotency_key, ${input.keyPrefix.length + 1})`;
  const [row] = rowsOf<{ ts: string }>(
    await tx.execute(sql`
      SELECT ${ts} AS ts FROM session_stops s
      WHERE s.session_id = ${input.sessionId.toLowerCase()}::uuid
        AND (s.own_input_of IS NULL OR EXISTS (
          SELECT 1 FROM linked_accounts la
          WHERE la.user_id = s.own_input_of AND la.provider = 'slack'
            AND la.external_tenant = ${input.writer.teamId}
            AND la.external_user_id = ${input.writer.slackUserId}
            AND la.status <> 'revoked'))
        AND left(s.idempotency_key, ${input.keyPrefix.length}) = ${input.keyPrefix}
        AND CASE WHEN ${ts} ~ '^[0-9]+[.][0-9]+$' THEN ${ts}::numeric END
          > ${input.after}::numeric
      ORDER BY ${ts}::numeric DESC LIMIT 1`),
  );
  return row?.ts ?? null;
}

/** What hangs on a session's context outside of it. */
export type ContextRestartParticipation = {
  /**
   * Ends what the session waited for, in the transaction of the restart, as
   * of `now`: what comes in later wakes no turn of the context given up.
   */
  contextRestarted(
    tx: Database,
    restart: { sessionId: string; now: Date },
  ): Promise<void>;
};

/**
 * The requester's stops, with the part of the surface the session works on.
 * Refused without it, before any statement.
 */
export function createPostgresSessionStops(
  db: Database,
  participation: Pick<SessionStopParticipation, "queuedInputCancelled"> &
    ContinuationSources &
    ContextRestartParticipation &
    AccountWaitsParticipation &
    RemindersParticipation &
    ClosedWorkParticipation &
    HandingSessionParticipation & {
      /** Takes the session's open waits back for a person; how many. */
      waitsTakenBack(
        tx: Database,
        sessionId: string,
        now: Date,
      ): Promise<number>;
      /** What the session waits for, and what came of that it was not told. */
      waitsOpen(tx: Database, sessionId: string): Promise<number>;
    },
): SessionStops {
  if (
    typeof participation?.queuedInputCancelled !== "function" ||
    typeof participation.contextRestarted !== "function" ||
    typeof participation.handingSessionStopped !== "function" ||
    typeof participation.accountWaitsStopped !== "function" ||
    typeof participation.remindersStopped !== "function" ||
    typeof participation.workClosed !== "function" ||
    typeof participation.waitsTakenBack !== "function" ||
    typeof participation.waitsOpen !== "function"
  ) {
    throw new Error("a stop of a session needs its surface's part");
  }
  return {
    async stoppedIn({ sessionIds, idempotencyKey }) {
      if (sessionIds.length === 0) return false;
      const [row] = await db
        .select({ sessionId: sessionStops.sessionId })
        .from(sessionStops)
        .where(
          and(
            inArray(
              sessionStops.sessionId,
              sessionIds.map((id) => id.toLowerCase()),
            ),
            eq(sessionStops.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);
      return row !== undefined;
    },

    cancelQueued(input: StopQueuedInput): Promise<StopQueuedResult> {
      const sessionId = input.sessionId.toLowerCase();
      return transactionWithBindingRetry(db, async (tx, attempt) => {
        const writer = await lockSessionWriter(tx, {
          principal: input.principal,
          action: "session.control",
          act: input.restart ? "control" : "interrupt",
        });
        // The lock a dispatch and a finalize take too: no queued turn starts
        // and no running one ends while this reads and cancels.
        const session = await lockSessionForControl(tx, {
          sessionId,
          ownerId: input.principal.ownerId,
          attempt,
        });
        if (session === null) return { outcome: "not_found" };
        const kind = input.restart ? "restart" : "stop";
        // A retry of this stop: what it did then, not what is running now,
        // even once the session has closed since.
        const [done] = await tx
          .select({
            kind: sessionStops.kind,
            cancelled: sessionStops.cancelled,
            waits: sessionStops.waits,
            runningTurnId: sessionStops.runningTurnId,
            ownInputOf: sessionStops.ownInputOf,
            othersWait: sessionStops.othersWait,
          })
          .from(sessionStops)
          .where(
            and(
              eq(sessionStops.sessionId, sessionId),
              eq(sessionStops.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1);
        if (done !== undefined) {
          if (done.kind !== kind) return { outcome: "conflict" };
          // Only that stop records a task cancelled while nothing ran.
          const unsaved = input.restart
            ? await unsavedAtRestart(tx, session, false)
            : null;
          return {
            outcome: "cancelled",
            ...(unsaved === null ? {} : { unsaved }),
            cancelled: done.cancelled,
            waits: done.waits,
            runningTurnId: done.runningTurnId,
            ...(done.ownInputOf !== null ? { turnAlone: true as const } : {}),
            ...(done.othersWait ? { othersWait: true as const } : {}),
            closed:
              done.ownInputOf === null &&
              session.admissionState === "closed" &&
              session.taskClosedReason === "cancelled" &&
              done.runningTurnId === null &&
              !(await anyTurnStarted(tx, sessionId)),
          };
        }
        const refused = await writer.refusal(session);
        if (refused !== null) return { outcome: refused };
        if (
          session.admissionState === "closed" ||
          session.admissionState === "closing"
        ) {
          return { outcome: "closed" };
        }
        // A restart is a person's call on a session that takes work. One an
        // operator has to decide on is left to that decision (start_fresh); one
        // that waits at its last save needs only a person.
        const fromSave = input.restart
          ? await messageGoesOnFromSave(tx, sessionId)
          : null;
        if (
          input.restart &&
          ((session.admissionState === "recovery_required" &&
            fromSave === null) ||
            (session.admissionState === "stopped" &&
              !(await resumableFromStopped(tx, session))))
        ) {
          return { outcome: "recovery_required" };
        }
        const now = await dbNow(tx);
        if (fromSave !== null) {
          await goOnFromSave(tx, fromSave.session, fromSave.point, {
            waited: fromSave.waited,
            work: fromSave.work,
            now,
            startsOver: true,
          });
        }
        const requestedBy = writer.turnOnly();
        const askedAs =
          input.turn === undefined ? undefined : Number(input.turn);
        // One message's input is its person's alone, whatever they control.
        const ownInputOf =
          askedAs === undefined
            ? requestedBy
            : (writer.requester?.userId ?? null);
        const wholeWork = ownInputOf === null && askedAs === undefined;
        const accounts = await participation.accountWaitsStopped(tx, {
          sessionId,
          askedBy: ownInputOf,
          ...(askedAs === undefined ? {} : { asked: askedAs }),
        });
        // Its work stays stopped until the word it waits for (session-rest.ts).
        const holds =
          wholeWork && !input.restart && input.archived === undefined;
        const row = {
          sessionId,
          idempotencyKey: input.idempotencyKey,
          kind,
          askedBy: input.principal.actor?.userId ?? null,
          // By when turns were handed out before it or since.
          createdAt: now,
          takenOut: askedAs ?? null,
        } as const;
        const heldBy = holds ? receiptActorOf(input.principal) : null;
        const waitingBefore = await inputWaitBefore(tx, session, now);
        const restedBefore =
          heldBy !== null && (await heldFor(tx, sessionId, heldBy));
        // First what no person sent, which is kept for that word to take along.
        let cancelled = 0;
        if (heldBy !== null) {
          await tx.insert(sessionStops).values({ ...row, cancelled, heldBy });
          cancelled = await settleRest(tx, sessionId);
        }
        const takenBack = await cancelQueuedInput(tx, {
          sessionId,
          terminalReason:
            input.archived !== undefined
              ? TURN_CODE_CHANNEL_ARCHIVED_REASON
              : ownInputOf === null
                ? "stop_requested"
                : OWN_INPUT_STOPPED_REASON,
          error: {
            code: "CONTROL_SUPERSEDED",
            message: "input cancelled by a stop before it ran",
          },
          now,
          // A turn that was to carry a parked one on is the work stopped.
          inputOnly: !holds && askedAs === undefined,
          ...(requestedBy === null
            ? {}
            : { requestedBy, alone: true as const }),
          ...(askedAs === undefined ? {} : { askedAs }),
        });
        cancelled += takenBack.length;
        const othersWait =
          requestedBy !== null && (await anyTurnQueued(tx, sessionId));
        const [running] = await tx
          .select({
            id: turns.id,
            sequence: turns.sequence,
            status: turns.status,
            attemptId: turns.attemptId,
          })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, sessionId),
              inArray(turns.status, OPEN_TURN_STATUSES),
              askedAs === undefined ? undefined : askedAsTurn(askedAs),
            ),
          )
          .orderBy(desc(turns.sequence))
          .limit(1);
        // With no turn open, what the last one left running is the work, for
        // whoever may stop a turn.
        const behind =
          running === undefined &&
          askedAs === undefined &&
          !input.restart &&
          input.archived === undefined
            ? await backgroundWorkOf(tx, session)
            : null;
        const runningTurnId =
          running === undefined
            ? (behind?.turn_id ?? null)
            : String(running.sequence);
        const closed =
          wholeWork &&
          running === undefined &&
          cancelled > 0 &&
          session.taskClosing !== null &&
          session.admissionState === "active" &&
          !(await anyTurnStarted(tx, sessionId));
        if (closed) {
          await closeUnstartedTask(tx, session, now, cancelled);
        }
        if (cancelled > 0) {
          await participation.queuedInputCancelled(tx, sessionId);
        }
        const handedOnStopped = await participation.handingSessionStopped(tx, {
          sessionId,
          askedBy: ownInputOf,
          ...(askedAs === undefined ? {} : { asked: askedAs }),
          ...(input.restart ? { forgets: true as const } : {}),
        });
        let restarted: Partial<typeof sessionStops.$inferInsert> = {};
        let unsaved: "kept" | "lost" | null = null;
        if (input.restart) {
          restarted = {
            throughTurn: await lastTurnOf(tx, sessionId),
            byUserId: writer.requester?.userId ?? null,
            requestsCancelled: await tx.$count(
              pendingRequests,
              and(
                eq(pendingRequests.sessionId, sessionId),
                isNull(pendingRequests.settledAt),
              ),
            ),
            // The time what it ended has too, which is how each finds the other.
            createdAt: now,
          };
          if (!closed) {
            // A turn carrying on a parked one would carry it into the new
            // context: it goes as well, though it is no input to count.
            await cancelQueuedInput(tx, {
              sessionId,
              terminalReason: "stop_requested",
              error: {
                code: "CONTROL_SUPERSEDED",
                message: "turn cancelled by a restart of the session's context",
              },
              now,
            });
            // What it goes on from (above) says what was not saved.
            const [held] = await tx
              .select()
              .from(sessions)
              .where(eq(sessions.id, sessionId));
            unsaved = await unsavedAtRestart(
              tx,
              held ?? session,
              input.discardUnsaved === true,
            );
            await requestContextRestart(tx, session, now);
          }
          await participation.contextRestarted(tx, { sessionId, now });
        }
        // What it only waited for is work too: a question, answered later,
        // would start it again. What it waits for outside goes on, and is kept
        // for the word the stop waits for.
        const given =
          askedAs !== undefined
            ? await cancelParkedOf(tx, { sessionId, askedAs }, now)
            : wholeWork && !closed
              ? await cancelParkedRequests(tx, { sessionId }, now)
              : 0;
        await settleStatus(tx, { sessionId, now });
        await announceInputWaitEnded(tx, {
          sessionId,
          waitingBefore,
          turnRowId: null,
          at: now,
        });
        const outside =
          input.archived !== undefined
            ? await participation.waitsTakenBack(tx, sessionId, now)
            : heldBy !== null && !restedBefore
              ? await participation.waitsOpen(tx, sessionId)
              : 0;
        const waits = Number(handedOnStopped) + given + outside + accounts;
        const result = {
          cancelled,
          waits,
          runningTurnId,
        };
        const did = {
          ...result,
          ...restarted,
          ownInputOf,
          othersWait,
          // One that stopped nothing holds nothing.
          heldBy:
            runningTurnId !== null || cancelled + waits > 0 ? heldBy : null,
        };
        await tx
          .insert(sessionStops)
          .values({ ...row, ...did })
          .onConflictDoUpdate({
            target: [sessionStops.sessionId, sessionStops.idempotencyKey],
            set: did,
          });
        await participation.remindersStopped(tx, sessionId);
        if (closed) await participation.workClosed(tx, sessionId);
        if (input.archived !== undefined) {
          if (
            running !== undefined &&
            running.attemptId !== null &&
            !(await turnInterruptPending(tx, running.id))
          ) {
            await interruptTurn(
              tx,
              {
                session,
                turn: running,
                principal: {},
                ownerId: session.ownerId,
                actor: null,
                at: now,
                reason: TURN_CODE_CHANNEL_ARCHIVED_REASON,
              },
              participation,
            );
          }
          await insertSystemReceipt(tx, {
            id: randomUUID(),
            requestId: null,
            ownerId: session.ownerId,
            operation: "stop_archived_code_channel",
            targetRef: {
              session_id: sessionId,
              turn_id: result.runningTurnId,
              request_id: null,
            },
            status: "succeeded",
            result: {
              reason: TURN_CODE_CHANNEL_ARCHIVED_REASON,
              archived_by_slack_user_id: input.archived.bySlackUserId,
              cancelled: result.cancelled,
              waits: result.waits,
            },
          });
        }
        return {
          outcome: "cancelled",
          ...result,
          ...(ownInputOf !== null ? { turnAlone: true as const } : {}),
          ...(othersWait ? { othersWait } : {}),
          ...(unsaved === null ? {} : { unsaved }),
          closed,
        };
      });
    },
  };
}

type SessionRow = typeof sessions.$inferSelect;

/** Ends what the asked turn waits for an answer on; how many. */
async function cancelParkedOf(
  tx: Database,
  { sessionId, askedAs }: { sessionId: string; askedAs: number },
  now: Date,
): Promise<number> {
  const asked = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), askedAsTurn(askedAs)));
  let cancelled = 0;
  for (const { id } of asked) {
    cancelled += await cancelParkedRequests(
      tx,
      { sessionId, turnRowId: id },
      now,
    );
  }
  return cancelled;
}

async function lastTurnOf(tx: Database, sessionId: string): Promise<number> {
  const [last] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  return last?.sequence ?? 0;
}

async function anyTurnQueued(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [queued] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")))
    .limit(1);
  return queued !== undefined;
}

async function anyTurnStarted(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [started] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), isNotNull(turns.startedAt)))
    .limit(1);
  return started !== undefined;
}

/**
 * Whether session `s` is one `closeUnstartedTask` closed, in SQL: a person
 * may still arm again what its thread waited for when they started it over.
 */
export const closedUnstarted = sql`(s.admission_state = 'closed'
  AND s.task_closed_reason = 'cancelled' AND NOT EXISTS (
    SELECT 1 FROM turns ran
    WHERE ran.session_id = s.id AND ran.started_at IS NOT NULL))`;

/** The same of one session. */
export const sessionClosedUnstarted = async (
  db: Database,
  sessionId: string,
): Promise<boolean> =>
  rowsOf(
    await db.execute(sql`
      SELECT 1 FROM sessions s
      WHERE s.id = ${sessionId}::uuid AND ${closedUnstarted}`),
  ).length > 0;

/**
 * A task stopped before its first turn started: nothing ran, so nothing is
 * left to resume once its input is cancelled, and open it would only wait to
 * close as abandoned. Closed as a recovery close leaves a session, the
 * task as cancelled.
 */
async function closeUnstartedTask(
  tx: Database,
  session: SessionRow,
  now: Date,
  cancelledTurnCount: number,
): Promise<void> {
  await closeSessionRow(
    tx,
    session,
    now,
    "superseded by a stop before the task's first turn",
  );
  await recordTaskClosedReason(tx, session.id, "cancelled");
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "stopped",
    extra: { admission_state: "closed", closed_by: STOP_BEFORE_START },
    turnRowId: null,
    now,
  });
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: "session_closed",
      closed_by: STOP_BEFORE_START,
      checkpoint_revision: hasRestorePoint(session)
        ? restoreBaseRevision(session)
        : null,
      cancelled_turn_count: cancelledTurnCount,
    },
    turnRowId: null,
    now,
  });
}
