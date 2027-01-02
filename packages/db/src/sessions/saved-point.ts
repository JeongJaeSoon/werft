import { randomUUID } from "node:crypto";
import { CONTINUED_FROM_SAVE_SUBTYPE } from "@werft-ai/contracts";
import type { EndingWork } from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import { workspaceStopHolds } from "../access-control/index.ts";
import { INPUT_RECEIPT_OPERATIONS } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  checkpoints,
  queueMessages,
  receipts,
  sessionEndings,
  sessions,
  turns,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import type { SessionRow } from "./fence.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import { stoppedByRestores } from "./restore-failures.ts";
import { queuedTurnCount } from "./resume-control.ts";
import {
  recordEvent,
  recordStatus,
  signalQueuedInput,
  takeInputAgain,
} from "./session-events.ts";
import type { SessionAlias } from "./session-fragments.ts";
import { pinRefusesLive } from "./session-spec-pin.ts";

/*
 * Going on from a session's last save: what came after it is written off
 * (`sessions.unsaved_turn_sequence`), no turn of it runs again, and the next
 * turn starts from the checkpoint the pointer still names. Each time leaves
 * one `session_endings` row with `saved_at`, which every reader of it reads:
 * the next turn's input, its answer's first line and the console.
 */

/**
 * `unsavedToldAt` is when the thread was told that work which cannot be
 * saved is given up. Cleared once a checkpoint commits and at each claim, and
 * set again only once a poll of a later stretch tells the thread anew.
 */
export const UNSAVED_TOLD_CLEARED = { unsavedToldAt: null } as const;

/** When the checkpoint the session goes on from was saved; null for none. */
export async function savedAtOf(
  tx: Database,
  session: SessionRow,
): Promise<Date | null> {
  if (!hasRestorePoint(session)) return null;
  const [base] = await tx
    .select({ committedAt: checkpoints.committedAt })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(
          checkpoints.revision,
          restoreBaseRevision(session) ?? session.checkpointRevision,
        ),
      ),
    )
    .limit(1);
  return base?.committedAt ?? null;
}

export type SavedPoint = {
  savedAt: Date;
  /** The last turn a worker was handed. */
  turn: typeof turns.$inferSelect;
};

/**
 * The save the session may go on from, by its row and before anyone asks why
 * it stopped; null when there is none to trust, when the save itself did not
 * open, and while something else keeps the session from work: an end or a
 * stop, a deleted source, a hiding, an execution not yet seen gone. The
 * caller holds the session row.
 */
export async function savedPointOf(
  tx: Database,
  session: SessionRow,
): Promise<SavedPoint | null> {
  if (
    // An agent's or a channel's emergency stop leaves it paused.
    (session.admissionState !== "active" &&
      session.admissionState !== "recovery_required") ||
    // A person ended the run whose turn it waits on.
    session.status === "stopped" ||
    session.executionId !== null ||
    session.executionRevokedAt !== null ||
    session.sourceDeletedAt !== null ||
    session.adminStop !== null ||
    session.workspaceReclaimId !== null ||
    session.contextRestartRequestedAt !== null ||
    stoppedByRestores(session) ||
    pinRefusesLive(session)
  ) {
    return null;
  }
  const savedAt = await savedAtOf(tx, session);
  if (savedAt === null) return null;
  const [hidden] = rowsOf<{ hidden: boolean }>(
    await tx.execute(
      sql`SELECT ${sessionCleanedUp(sql`${session.id}::uuid`)} AS hidden`,
    ),
  );
  if (
    hidden?.hidden !== false ||
    (await workspaceStopHolds(tx, session.workspaceId))
  ) {
    return null;
  }
  const [turn] = await tx
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        isNotNull(turns.deliveryStartedAt),
        notInArray(turns.status, ["queued", "cancelled"]),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  return turn === undefined ? null : { savedAt, turn };
}

type EndingRow = typeof sessionEndings.$inferSelect;

/** The row of a session that waits, over its last turn, before it goes on. */
export async function waitingAtSave(
  tx: Database,
  sessionId: string,
  turnId: number,
): Promise<EndingRow | null> {
  const [row] = await tx
    .select()
    .from(sessionEndings)
    .where(
      and(
        eq(sessionEndings.sessionId, sessionId),
        eq(sessionEndings.turnId, turnId),
        isNotNull(sessionEndings.savedAt),
        isNull(sessionEndings.continuedAt),
      ),
    )
    .orderBy(desc(sessionEndings.createdAt))
    .limit(1);
  return row ?? null;
}

/** What no one is asked about any more is left as nobody could confirm it. */
export const askedNoMore = (work: readonly EndingWork[]): EndingWork[] =>
  work.map((item) =>
    item.outcome === "unread" || item.outcome === "open"
      ? { ...item, outcome: "unknown" as const }
      : item,
  );

/**
 * The session goes on from `point`, which savedPointOf gave under the lock
 * still held: what waits in line runs, in its order. `work` is what the last
 * turn was doing outside; a row that waited has its own.
 */
export async function goOnFromSave(
  tx: Database,
  session: SessionRow,
  point: SavedPoint,
  input: {
    waited?: Pick<EndingRow, "receiptId" | "work"> | null;
    work: readonly EndingWork[];
    now: Date;
    /** Its context is started over right after: nobody is told of the save. */
    startsOver?: true;
  },
): Promise<void> {
  const { now, waited } = input;
  const on = {
    work: askedNoMore(waited?.work ?? input.work),
    continuedAt: now,
    nextLookAt: null,
    readDueAt: null,
  };
  if (waited) {
    await tx
      .update(sessionEndings)
      .set({
        ...on,
        // What its people were told may still be confirmed.
        nextLookAt: sql`CASE WHEN ${sessionEndings.toldAt} IS NOT NULL THEN ${sessionEndings.nextLookAt} END`,
      })
      .where(eq(sessionEndings.receiptId, waited.receiptId));
  } else {
    await tx.insert(sessionEndings).values({
      receiptId: randomUUID(),
      sessionId: session.id,
      turnId: point.turn.id,
      openPushIds: [],
      goneAt: now,
      savedAt: point.savedAt,
      createdAt: now,
      ...on,
    });
  }
  await leaveUnknownTurns(tx, session.id, point.turn.sequence, now);
  const queued = await queuedTurnCount(tx, session.id);
  const by = [
    "input",
    "restart",
    "worker_gone",
    "gap_at_claim",
    "work_confirmed",
  ] as const;
  const status = await takeInputAgain(tx, session.id, by, {
    revision: sql`${sessions.revision} + 1`,
    leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
    unsavedTurnSequence: point.turn.sequence,
    checkpointPendingReason: null,
    checkpointPendingCause: null,
    checkpointPendingAttemptId: null,
    ...UNSAVED_TOLD_CLEARED,
    updatedAt: now,
    workspaceReclaimedAt: null,
    workspaceStamp: null,
  });
  await signalQueuedInput(tx, session, queued, now);
  if (input.startsOver !== true) {
    await recordEvent(tx, {
      sessionId: session.id,
      type: "system",
      payload: {
        type: "system",
        subtype: CONTINUED_FROM_SAVE_SUBTYPE,
        saved_at: point.savedAt.toISOString(),
        after_turn_id: String(point.turn.sequence),
      },
      turnRowId: null,
      now,
    });
  }
  await recordStatus(tx, {
    sessionId: session.id,
    phase: status,
    extra: { admission_state: "active" },
    turnRowId: null,
    now,
  });
}

/**
 * The turns whose outcome nobody knows stay so, and none is run again: their
 * place at the head of the line goes, and their receipts no longer say that
 * a decision is waited for.
 */
export async function leaveUnknownTurns(
  tx: Database,
  sessionId: string,
  through: number,
  now: Date,
): Promise<void> {
  const unknown = await tx
    .select({ id: turns.id, sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.status, "outcome_unknown"),
        sql`${turns.sequence} <= ${through}`,
      ),
    );
  if (unknown.length === 0) return;
  await tx.delete(queueMessages).where(
    inArray(
      queueMessages.turnId,
      unknown.map(({ id }) => id),
    ),
  );
  await tx
    .update(receipts)
    .set({
      error: {
        code: "CONTROL_SUPERSEDED",
        message:
          "the session went on from its last save before the turn's outcome was known; the input is not run again, and effects it had outside are not reverted",
      },
      updatedAt: now,
    })
    .where(
      and(
        inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
        eq(receipts.status, "unknown"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
        inArray(
          sql`${receipts.targetRef}->>'turn_id'`,
          unknown.map(({ sequence }) => String(sequence)),
        ),
      ),
    );
}

/**
 * Whether the `session_endings` row is of an emergency stop
 * (leaveUnsavedAtStop): it goes on at once, with its execution not yet seen
 * gone.
 */
export const byEmergencyStop = (row: "se") =>
  sql<boolean>`(${sql.raw(row)}.gone_at IS NULL AND ${sql.raw(row)}.continued_at IS NOT NULL)`;

/** What a session went on from, for the first turns after it. */
export type WentOn = {
  /** Null where an emergency stop came before the first save. */
  savedAt: Date | null;
  work: readonly EndingWork[];
  /** Whether people were told as it was cut off, before it went on. */
  told: boolean;
};

/**
 * The save turn `sequence` goes on from: the last one the session went on
 * from before it, while no turn since has completed and nobody has started
 * its context over. The same on every delivery of the turn.
 */
export async function wentOnBefore(
  tx: Database,
  sessionId: string,
  sequence: number,
): Promise<WentOn | null> {
  const [row] = rowsOf<{
    saved_ms: number | null;
    work: EndingWork[] | null;
    told: boolean;
  }>(await tx.execute(wentOn(sql`${sessionId}::uuid`, sql`${sequence}`)));
  return row === undefined
    ? null
    : {
        savedAt: row.saved_ms === null ? null : new Date(Number(row.saved_ms)),
        work: row.work ?? [],
        told: row.told,
      };
}

const wentOn = (sessionId: unknown, sequence: unknown) => sql`
  SELECT (extract(epoch FROM se.saved_at) * 1000)::float8 AS saved_ms,
    se.work, se.told_at IS NOT NULL AS told, ${byEmergencyStop("se")} AS stopped
  FROM session_endings se JOIN turns gone ON gone.id = se.turn_id
    JOIN sessions s ON s.id = se.session_id
  WHERE se.session_id = ${sessionId}
    AND se.continued_at IS NOT NULL AND gone.sequence < ${sequence}
    AND gone.sequence > coalesce(s.context_reset_turn_sequence, 0)
    AND NOT EXISTS (
      SELECT 1 FROM turns answered
      WHERE answered.session_id = gone.session_id
        AND answered.status = 'completed'
        AND answered.sequence > gone.sequence
        AND answered.sequence < ${sequence}
    )
  ORDER BY gone.sequence DESC, se.continued_at DESC
  LIMIT 1`;

/** `wentOnOfTurn`: when that save was made, in milliseconds, or null for none,
 * and whether an emergency stop kept the rest from being saved. */
export type WentOnSaid = { savedMs: number | null; stopped: boolean };

/**
 * What the outer statement's `turns` row goes on from, for the answer to say;
 * null for a turn that goes on from nothing of the kind, and where the people
 * were told as it was cut off.
 */
export const wentOnOfTurn = sql<WentOnSaid | null>`(SELECT jsonb_build_object('savedMs', o.saved_ms, 'stopped', o.stopped)
    FROM (${wentOn(turns.sessionId, turns.sequence)}) o WHERE NOT o.told)`;

/**
 * Whether `turn` was cut off and its thread hears of that by the save its
 * session waits at (`SessionEndingParts.tellAtSave`), not by a line of the
 * turn's own: `told` already, or perhaps still to be (`held`).
 */
export const cutTurnAtSave = (
  turn: '"turns"' | "t" | "ot",
  which: "told" | "held",
) => {
  const at = sql.raw(turn);
  return sql`(${at}.status <> 'completed' AND EXISTS (
    SELECT 1 FROM session_endings se
    WHERE se.session_id = ${at}.session_id AND se.turn_id = ${at}.id
      AND se.saved_at IS NOT NULL
      AND (se.told_at IS NOT NULL${which === "told" ? sql`` : sql` OR se.continued_at IS NULL`})))`;
};

/**
 * Whether `session`, in recovery_required, waits at its last save: `idle`, as
 * waitAtSave leaves it, for the row outlives a wait an operator settled, and
 * not over such a turn once a later one ran. Declared, not a constant:
 * a module that imports this one in a cycle calls it as it loads.
 */
export function waitsAtSave(session: SessionAlias) {
  return sql`(${session}.status = 'idle' AND EXISTS (
  SELECT 1 FROM session_endings se JOIN turns gone ON gone.id = se.turn_id
  WHERE se.session_id = ${session}.id AND se.saved_at IS NOT NULL
    AND se.continued_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM turns later
      WHERE later.session_id = gone.session_id
        AND later.sequence > gone.sequence
        AND later.delivery_started_at IS NOT NULL)))`;
}

/**
 * Whether the session `s` waits at its last save while what it left outside
 * may still be confirmed: no one was told yet that it was not.
 */
const confirmsAtSave = (session: "s") => sql<boolean>`EXISTS (
  SELECT 1 FROM session_endings se
  WHERE se.session_id = ${sql.raw(session)}.id AND se.saved_at IS NOT NULL
    AND se.continued_at IS NULL AND se.told_at IS NULL
    AND se.next_look_at IS NOT NULL)`;

/**
 * Whether the session `s` was cut off and may still go on by itself: what it
 * left outside is being confirmed, or its execution is not yet seen gone. A
 * worker that ends its turn as unknown is still bound; only the exit, which
 * takes the binding off, settles whether the session goes on (settleCutTurn).
 */
export const mayGoOnFromCut = (session: "s") => sql<boolean>`(
  (${sql.raw(session)}.admission_state = 'recovery_required'
    AND ${sql.raw(session)}.execution_id IS NOT NULL)
  OR ${confirmsAtSave(session)})`;

/**
 * Whether the session `s` goes on only as a person decides, whatever is in
 * line there or would wake it: it was cut off, and stays so.
 */
export const waitsOnPerson = (session: "s") =>
  sql<boolean>`(${sql.raw(session)}.admission_state = 'recovery_required'
    AND NOT ${mayGoOnFromCut(session)})`;
