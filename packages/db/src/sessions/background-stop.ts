import {
  type CheckpointBlockReason,
  receiptActorSchema,
  stoppedBackgroundCommands,
  stoppedForSeatHandover,
} from "@werft-ai/contracts";
import { and, desc, eq, exists, gt, isNotNull, isNull } from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  controlIntents,
  receipts,
  type sessions,
  turns,
} from "../schema.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";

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
const openStops = (db: Database, attemptId: string) =>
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
 * Those of a worker's new events that say it stopped its background work for a
 * seat handover when a person had it stopped: a worker of an older release is
 * not told whose stop it is.
 */
export async function stopsByPerson<E extends { data: unknown }>(
  db: Database,
  attemptId: string,
  events: readonly E[],
): Promise<ReadonlySet<E>> {
  const stops = events.filter(
    ({ data }) =>
      stoppedBackgroundCommands(data) !== null && stoppedForSeatHandover(data),
  );
  const asked = stops.length > 0 && (await backgroundStopAsked(db, attemptId));
  return new Set(asked ? stops : []);
}

/**
 * The ended turn whose work still runs behind it, on the worker the session
 * has now, and whether that work was asked to stop. Null when none does, and
 * while a turn is open: a stop of that one ends both.
 */
export async function backgroundWorkOf(
  db: Database,
  session: Pick<
    typeof sessions.$inferSelect,
    | "id"
    | "executionId"
    | "admissionState"
    | "checkpointPendingReason"
    | "checkpointPendingAttemptId"
  >,
): Promise<{ turn_id: string; stopping: boolean } | null> {
  const { executionId, checkpointPendingAttemptId: attemptId } = session;
  if (
    session.admissionState !== "active" ||
    session.checkpointPendingReason !== "background_writer" ||
    executionId === null ||
    attemptId === null
  ) {
    return null;
  }
  const [last] = await db
    .select({ sequence: turns.sequence, endedAt: turns.endedAt })
    .from(turns)
    .innerJoin(attempts, eq(attempts.id, turns.attemptId))
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.attemptId, attemptId),
        eq(attempts.executionId, executionId),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined || last.endedAt === null) return null;
  return {
    turn_id: String(last.sequence),
    stopping: await backgroundStopAsked(db, attemptId),
  };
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
      leftWork: true,
      actorUserId: by.data?.actor_user_id ?? null,
      key: `turn:${turnRowId}`,
    });
  }
}
