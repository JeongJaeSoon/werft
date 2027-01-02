import { randomUUID } from "node:crypto";
import {
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import {
  admissionBy,
  type Principal,
  publicStatus,
  REQUEST_CANCELLED_BY_AGENT_DELETION,
  REQUEST_CANCELLED_BY_AGENT_STOP,
  type REQUEST_CANCELLED_BY_DENIAL,
  REQUEST_CANCELLED_BY_HIDING,
  type REQUEST_CANCELLED_BY_TEAM_CHANGE,
  REQUEST_CANCELLED_BY_WORKSPACE_STOP,
  type RequestStopReason,
  receiptActorOf,
} from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  INPUT_RECEIPT_OPERATIONS,
  OPEN_TURN_STATUSES,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  queueMessages,
  receipts,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { stopExecution } from "./control-unit-of-work.ts";
import { PAUSE } from "./drain.ts";
import { pauseReceiptResult } from "./pause-control.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { CREATE_SESSION, SESSIONS_RESOURCE } from "./postgres-unit-of-work.ts";
import { cancelQueuedInput, stoppedBy } from "./queued-input.ts";
import {
  insertPrincipalReceipt,
  insertReceipt,
  systemReceipt,
} from "./receipt-writes.ts";
import {
  announceInputWaitEnded,
  inputWaitBefore,
  recordEvent,
  recordStatus,
} from "./session-events.ts";
import { CLOSING_ADMISSION_STATES } from "./status-sets.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";
import { settleTurnInterrupts } from "./turn-interrupts.ts";
import { leaveUnsavedAtStop } from "./unsaved-leave.ts";

export const EMERGENCY_STOPPED = TURN_EMERGENCY_STOPPED_REASON;

/**
 * What stops the sessions: an emergency stop someone may end, the deletion
 * of their agent, which no one ends, or an owner hiding their conversation.
 * The deletion pauses for no reason of the platform's, since a pause reason
 * names what a resume waits for; the hiding pauses nothing (`stopSession`).
 */
type StopCause =
  | typeof EMERGENCY_STOPPED
  | typeof TURN_AGENT_DELETED_REASON
  | typeof TURN_CONVERSATION_HIDDEN_REASON;
const CAUSES = {
  [EMERGENCY_STOPPED]: {
    by: "emergency stop",
    pauseReason: EMERGENCY_STOPPED,
    cut: "cut off by an emergency stop of its Slack channel",
  },
  [TURN_AGENT_DELETED_REASON]: {
    by: "agent deletion",
    pauseReason: null,
    cut: "cut off by the deletion of its agent",
  },
  [TURN_CONVERSATION_HIDDEN_REASON]: {
    by: "hiding of its conversation",
    cut: "cut off by an owner hiding its conversation",
  },
} as const;
type StopInput = { now: Date; attempt: number; cause?: StopCause };

/**
 * The part the surface a stop is of has in stopping a session: the rows it
 * keeps of what the stop did, each written where the stop wrote it when it
 * did that itself.
 */
export type SessionStopParticipation = {
  /**
   * Once the stop has cut the session's running turns and settled what hung
   * on them (interrupts, push intents, queued messages, input receipts).
   */
  turnsCut(tx: Database, sessionId: string): Promise<void>;
  /** Once a stop the requester asked for has cancelled the session's queued input. */
  queuedInputCancelled(tx: Database, sessionId: string): Promise<void>;
  /** The thread that hears of the push intents the cut ended. */
  notices: SessionThreadNotices;
};

const NEEDS_SURFACE = "a stop of a session needs its surface's part";

const refuseWithoutSurface = (participation: SessionStopParticipation) => {
  if (typeof participation?.turnsCut !== "function")
    throw new Error(NEEDS_SURFACE);
};

/**
 * The workspace's sessions a stop may cover, as `s`: those not closing or
 * closed, and those that are while an execution is still bound to them. The
 * statement up to its condition on them, the id, the parent conversation and
 * the session and agent that handed it its work, which it tests, and the id
 * order a stop locks them in.
 */
export const stoppableSessions = (workspaceId: string) => ({
  select: sql`SELECT s.id::text AS id FROM sessions s
      WHERE s.workspace_id = ${workspaceId}::uuid
        AND (s.admission_state NOT IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})
          OR s.execution_id IS NOT NULL)`,
  id: sql`s.id`,
  parentConversation: sql`s.parent_conversation_id`,
  handedFrom: sql`s.handed_from_session_id`,
  handedBy: sql`s.handed_by_agent_id`,
  order: sql`ORDER BY s.id`,
});

/**
 * The sessions, each stopped in id order in the caller's transaction: its running turn fails as cut off, its
 * queued input is cancelled and its worker is fenced out, so nothing it does
 * after this is taken. One with a restore point is paused for
 * `emergency_stopped`, one already paused is marked so; neither resumes
 * while the stop holds. What no save holds is given up (leaveUnsavedAtStop),
 * so a resume needs no recovery decision, and one with no save at all goes on
 * from the next message that comes after the stop. For the deletion of their
 * agent (`cause`) the same, under that reason, and the pause has none.
 * Refused without the surface's part, before any statement.
 */
export async function stopSessionsWork(
  tx: Database,
  sessionIds: readonly string[],
  input: StopInput,
  participation: SessionStopParticipation,
): Promise<{ sessions: number; turns: number }> {
  refuseWithoutSurface(participation);
  const counts = { sessions: 0, turns: 0 };
  for (const id of [...sessionIds].sort()) {
    const stopped = await stopSession(tx, id, input, participation);
    if (stopped.paused) counts.sessions += 1;
    counts.turns += stopped.cut;
  }
  return counts;
}

/**
 * A session that joins the channel while its agent is stopped there (made
 * as the stop ran, linked after it) is stopped as it joins, as the stop
 * would have. The caller holds the channel's lock, as the stop does. The
 * same, for `cause`, of one that joins a thread an owner hid.
 * Refused without the surface's part, before any statement.
 */
export async function stopJoiningSession(
  tx: Database,
  sessionId: string,
  participation: SessionStopParticipation,
  cause?: StopCause,
): Promise<void> {
  refuseWithoutSurface(participation);
  await stopSession(
    tx,
    sessionId,
    { now: await dbNow(tx), attempt: 0, ...(cause ? { cause } : {}) },
    participation,
  );
}

/**
 * The session made with a thread link's id as its idempotency key, before
 * the link held it: what the outer statement selects, the joins from the
 * link named `link`, and that the session was made.
 */
export const sessionMadeUnderLinkKey = (link: "l") => {
  const l = sql.raw(link);
  return {
    session: sql`(r.result ->> 'session_id')::uuid`,
    join: sql`JOIN idempotency_keys k ON k.principal = ${l}.workspace_id::text
      AND k.operation = ${CREATE_SESSION}
      AND k.resource = ${SESSIONS_RESOURCE}
      AND k.key = ${l}.id::text
    JOIN receipts r ON r.id = k.receipt_id`,
    made: sql`r.result ->> 'session_id' IS NOT NULL`,
  };
};

/**
 * A change of managing team stops no session (team-change-requests.ts), and a
 * denial only the turn that asked (request-denial.ts).
 */
type SessionStopReason = Exclude<
  RequestStopReason,
  typeof REQUEST_CANCELLED_BY_TEAM_CHANGE | typeof REQUEST_CANCELLED_BY_DENIAL
>;
const REQUEST_STOPPED_BY: Record<SessionStopReason, string> = {
  [REQUEST_CANCELLED_BY_AGENT_STOP]: "an emergency stop of its agent",
  [REQUEST_CANCELLED_BY_WORKSPACE_STOP]: "an emergency stop of its workspace",
  [REQUEST_CANCELLED_BY_AGENT_DELETION]: "the deletion of its agent",
  [REQUEST_CANCELLED_BY_HIDING]: "an owner hiding its conversation",
};
const cancelledByStop = (reason: SessionStopReason) => ({
  code: "REQUEST_STALE",
  message: `the request was cancelled by ${REQUEST_STOPPED_BY[reason]}`,
});

/**
 * The approvals and questions the sessions wait on, cancelled in an
 * emergency stop of their agent or their workspace or as their agent is
 * deleted (`reason` says which), after the stop locked and stopped each
 * session: a parked one, answered or not, as a person's end of its turn
 * cancels it, and one of a fenced worker the stop's own `now` closed. Each
 * settles cancelled with `reason`, which refuses every later answer to it,
 * turned on again or not. An answer given to one fails its receipt; one
 * nobody answered gets a failed `answer` receipt with that reason, as a
 * refused answer does. Answers how many it cancelled.
 */
export async function cancelWaitingRequests(
  tx: Database,
  input: {
    sessionIds: readonly string[];
    now: Date;
    principal: Principal;
    reason: SessionStopReason;
  },
): Promise<number> {
  if (input.sessionIds.length === 0) return 0;
  const cancelledError = cancelledByStop(input.reason);
  const at = sql`${input.now.toISOString()}::timestamptz`;
  const waiting = sql`p.session_id IN (${sql.join(
    [...input.sessionIds].sort().map((id) => sql`${id}::uuid`),
    sql`, `,
  )}) AND (
      (p.parked_at IS NOT NULL
        AND (p.settled_at IS NULL OR p.settled_outcome = 'expired'))
      OR (p.parked_at IS NULL AND p.answered_at IS NULL
        AND p.settled_at IS NULL AND p.resolved_at = ${at}
        AND p.expires_at > ${at}))`;
  // Read before the cancel: whether a stream said each parked session waits.
  const parked = rowsOf<{ id: string; inputAnnounced: boolean }>(
    await tx.execute(sql`
      SELECT DISTINCT s.id::text AS id, s.input_announced AS "inputAnnounced"
      FROM pending_requests p JOIN sessions s ON s.id = p.session_id
      WHERE ${waiting} AND p.parked_at IS NOT NULL
      ORDER BY 1`),
  );
  const waitedBefore = new Map<string, boolean>();
  for (const session of parked) {
    waitedBefore.set(session.id, await inputWaitBefore(tx, session, input.now));
  }
  const cancelled = rowsOf<{
    requestId: string;
    sessionId: string;
    ownerId: string;
    turnSequence: string;
    answerReceiptId: string | null;
  }>(
    await tx.execute(sql`
      UPDATE pending_requests p SET
        resolved_at = coalesce(p.resolved_at, ${at}),
        settled_at = ${at}, settled_outcome = 'cancelled',
        settled_reason = ${input.reason}
      FROM turns t, sessions s
      WHERE t.id = p.turn_id AND s.id = p.session_id AND ${waiting}
      RETURNING p.request_id AS "requestId",
        p.session_id::text AS "sessionId", s.owner_id AS "ownerId",
        t.sequence::text AS "turnSequence",
        p.answer_receipt_id::text AS "answerReceiptId"`),
  ).sort((a, b) => a.requestId.localeCompare(b.requestId));
  const answered = cancelled.flatMap((row) =>
    row.answerReceiptId === null ? [] : [row.answerReceiptId],
  );
  if (answered.length > 0) {
    await tx
      .update(receipts)
      .set({ status: "failed", error: cancelledError, updatedAt: input.now })
      .where(
        and(inArray(receipts.id, answered), eq(receipts.status, "accepted")),
      );
  }
  for (const row of cancelled) {
    if (row.answerReceiptId !== null) continue;
    await insertPrincipalReceipt(tx, input.principal, {
      id: randomUUID(),
      ownerId: row.ownerId,
      actor: receiptActorOf(input.principal),
      operation: "answer",
      targetRef: {
        session_id: row.sessionId,
        turn_id: row.turnSequence,
        request_id: row.requestId,
      },
      status: "failed",
      result: { reason_code: input.reason },
      error: cancelledError,
    });
  }
  for (const [sessionId, waitingBefore] of waitedBefore) {
    await announceInputWaitEnded(tx, {
      sessionId,
      waitingBefore,
      turnRowId: null,
      at: input.now,
    });
  }
  return cancelled.length;
}

/**
 * The turns of the outer statement's session `session` an emergency stop
 * cut off, as `t`: the join, the condition on it, and a cut turn's sequence.
 * `ended` is the condition on any turn that ended with a word for its thread,
 * an answer when `completed`, else a failure.
 */
export const cutTurnsOf = (session: "l.session_id") => ({
  join: sql`JOIN turns t ON t.session_id = ${sql.raw(session)}`,
  cut: sql`t.status = 'failed'
      AND t.terminal_reason = ${EMERGENCY_STOPPED}`,
  ended: sql`t.status IN ('completed', 'failed', 'outcome_unknown')`,
  completed: sql`t.status = 'completed'`,
  sequence: sql`t.sequence`,
  createdAt: sql`t.created_at`,
});

/**
 * The platform's pause, as a deleted source opens it: no person asked, so
 * the receipt has no actor; one still draining settles once the execution
 * is seen gone.
 */
async function writePlatformPause(
  tx: Database,
  session: NonNullable<Awaited<ReturnType<typeof lockSessionForControl>>>,
  pendingKill: boolean,
): Promise<void> {
  await insertReceipt(
    tx,
    systemReceipt({
      id: randomUUID(),
      ownerId: session.ownerId,
      actor: null,
      requestId: null,
      operation: PAUSE,
      targetRef: { session_id: session.id, turn_id: null, request_id: null },
      status: pendingKill ? "accepted" : "succeeded",
      result: pendingKill ? null : await pauseReceiptResult(tx, session),
      createdAt: sql`clock_timestamp()`,
      updatedAt: sql`clock_timestamp()`,
    }),
  );
}

async function stopSession(
  tx: Database,
  sessionId: string,
  input: StopInput,
  participation: SessionStopParticipation,
): Promise<{ paused: boolean; cut: number }> {
  const { now, cause = EMERGENCY_STOPPED } = input;
  const { by } = CAUSES[cause];
  const session = await lockSessionForControl(tx, {
    sessionId,
    attempt: input.attempt,
  });
  if (session === null) return { paused: false, cut: 0 };
  const hides = cause === TURN_CONVERSATION_HIDDEN_REASON;
  const pauseReason = hides ? session.pauseReason : CAUSES[cause].pauseReason;
  // A suspect volume is restored from the checkpoint, never reused, whatever
  // state the stop finds the session in.
  if (session.workspaceStamp !== null) {
    await tx
      .update(sessions)
      .set({ workspaceStamp: null })
      .where(eq(sessions.id, session.id));
  }
  const from = session.admissionState;
  // A hidden conversation takes nothing by itself, so a hiding adds no pause:
  // brought back, the session goes on with the next message. A pause it finds
  // stays for its own reason, but for a wait on an answer, whose question ends.
  const frees =
    hides &&
    (from === "active" ||
      from === "resuming" ||
      session.pauseReason === "awaiting_input");
  // Paused already: it stays so, under the stop, until the channel is on,
  // and what waited for its resume never runs.
  if (from === "paused") {
    await stopExecution(tx, session, { now, by });
    if (frees) {
      await tx
        .update(sessions)
        .set({
          revision: sql`${sessions.revision} + 1`,
          ...admissionBy("active", "platform_stop"),
          updatedAt: now,
        })
        .where(eq(sessions.id, session.id));
    } else if (session.pauseReason !== pauseReason) {
      await tx
        .update(sessions)
        .set({
          revision: sql`${sessions.revision} + 1`,
          pauseReason,
          updatedAt: now,
        })
        .where(eq(sessions.id, session.id));
      // The stop's pause from here, as sessionAgentStopOf reads it: one
      // already paused by a stop keeps that stop's.
      await writePlatformPause(tx, session, false);
    }
    return { paused: false, cut: 0 };
  }
  // Its worker ended a turn without knowing how and is still bound: the exit
  // would settle that and could take the session on, so it is paused as one at
  // work is.
  const unsettled =
    cause === EMERGENCY_STOPPED &&
    from === "recovery_required" &&
    session.executionId !== null &&
    hasRestorePoint(session);
  // Waiting on an operator's recovery decision or on a resume: nothing
  // runs, and what waits for one never runs either.
  if (
    (from === "recovery_required" && !unsettled) ||
    from === "stopping" ||
    from === "stopped"
  ) {
    await cancelQueuedInput(tx, { sessionId, now, ...stoppedBy(by) });
    return { paused: false, cut: 0 };
  }
  // Ended by a person, with its worker still up: the worker is fenced out and
  // killed. The session closes as asked, so the turn is not cut here but
  // reads as the end leaves it once the worker is gone.
  if (CLOSING_ADMISSION_STATES.includes(from)) {
    if (session.executionId === null) return { paused: false, cut: 0 };
    const { inputWait } = await stopExecution(tx, session, { now, by });
    await tx
      .update(sessions)
      .set({
        revision: sql`${sessions.revision} + 1`,
        leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
        updatedAt: now,
      })
      .where(eq(sessions.id, session.id));
    await announceInputWaitEnded(tx, {
      sessionId: session.id,
      ...inputWait,
      turnRowId: null,
    });
    return { paused: false, cut: 0 };
  }
  // Only these run or are about to; a legacy pod binding has no fence to
  // stop it with.
  if (
    from !== "active" &&
    from !== "pausing" &&
    from !== "resuming" &&
    !unsettled
  ) {
    return { paused: false, cut: 0 };
  }
  if (session.executionId === null && session.podId !== null) {
    return { paused: false, cut: 0 };
  }
  // Queued input never runs, open questions close, the execution is told
  // to stop and a pause or resume under way is superseded.
  const { pendingKill } = await stopExecution(tx, session, { now, by });
  const cut = await cutRunningTurns(tx, session.id, now, cause, participation);
  // Nothing is left to run: a launch the scheduler has not made yet is not
  // made, and a session that only waited for one reads idle.
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  const idle = cut.length > 0 || session.status === "queued" || unsettled;
  const unsaved =
    cause === EMERGENCY_STOPPED
      ? await leaveUnsavedAtStop(tx, session, cut, now)
      : null;
  // A pause stands on a committed checkpoint (pauseBlocker), so one with
  // none could never settle paused: it takes work, its run cut and fenced,
  // but no input while the stop holds (emergencyStopHolds), and goes on with
  // the next message that comes.
  const pauses = !frees && hasRestorePoint(session);
  const moved = pauses
    ? admissionBy(pendingKill ? "pausing" : "paused", "platform_stop")
    : frees || unsaved !== null
      ? admissionBy("active", "platform_stop")
      : null;
  const into = moved?.admissionState ?? from;
  await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      // Every request of the fenced worker is refused from now.
      ...(pendingKill ? { leaseEpoch: sql`${sessions.leaseEpoch} + 1` } : {}),
      ...moved,
      ...(pauses ? { pauseReason } : {}),
      ...(idle ? { status: "idle" as const } : {}),
      ...(cut.length > 0 ? { lastTurnAt: now } : {}),
      ...unsaved?.set,
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  if (pauses) await writePlatformPause(tx, session, pendingKill);
  await recordStatus(tx, {
    sessionId: session.id,
    phase: publicStatus(
      idle ? "idle" : session.status,
      await awaitingInputAt(tx, session.id, await dbNow(tx)),
    ),
    extra: { admission_state: into, reason: cause },
    turnRowId: null,
    now,
  });
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: cause,
      from_admission_state: from,
      admission_state: into,
      cut_turn_ids: cut.map((turn) => String(turn.sequence)),
    },
    turnRowId: null,
    now,
  });
  await unsaved?.tell();
  return { paused: true, cut: cut.length };
}

/**
 * The session's running turns end `failed` as cut off, as a lost lease ends
 * them: what they did after the last checkpoint is for a person to check,
 * and a person's [Continue] is the only way on from them.
 */
async function cutRunningTurns(
  tx: Database,
  sessionId: string,
  now: Date,
  cause: StopCause,
  participation: SessionStopParticipation,
): Promise<{ id: number; sequence: number }[]> {
  const cut = await tx
    .update(turns)
    .set({
      status: "failed",
      endedAt: now,
      terminalReason: cause,
      errorCode: "SESSION_STOPPED",
    })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  if (cut.length === 0) return cut;
  for (const turn of cut) {
    await settleTurnInterrupts(tx, {
      sessionId,
      turnRowId: turn.id,
      turnSequence: turn.sequence,
      terminal: "failed",
      terminalReason: cause,
      at: now,
    });
  }
  const ids = cut.map((turn) => turn.id);
  await tx.delete(queueMessages).where(inArray(queueMessages.turnId, ids));
  // `result` stays the acceptance response (receiptSchema.result).
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "SESSION_STOPPED",
        message: CAUSES[cause].cut,
      },
      updatedAt: now,
    })
    .where(
      and(
        inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
        inArray(
          sql`${receipts.targetRef}->>'turn_id'`,
          cut.map((turn) => String(turn.sequence)),
        ),
      ),
    );
  await participation.turnsCut(tx, sessionId);
  return cut;
}
