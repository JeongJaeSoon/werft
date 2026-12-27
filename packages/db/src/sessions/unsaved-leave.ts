import { randomUUID } from "node:crypto";
import {
  checkpointBlockReasonSchema,
  UNSAVED_WORK_DROPPED_SUBTYPE,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  LEAVES_UNSAVED,
  type ReleaseInput,
  storedPendingReasonHoldsWork,
  UNSAVED_RULES,
} from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  sessionEndingNotices,
  sessionEndings,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { savesStillFail } from "./ending-rows.ts";
import type { Fenced, SessionRow } from "./fence.ts";
import { savedAtOf, UNSAVED_TOLD_CLEARED } from "./saved-point.ts";
import { askersOf } from "./session-endings.ts";
import { recordEvent } from "./session-events.ts";
import {
  idleForSec,
  mayLeaveUnsaved,
  stayedSinceLastTurn,
} from "./slot-room.ts";
import { leftUnknown } from "./status-sets.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/** What stands in the way of these does not end by itself. */
const TOLD_SOON: readonly (string | null)[] = [
  null,
  checkpointBlockReasonSchema.enum.publish_failed,
  checkpointBlockReasonSchema.enum.workspace_too_large,
];

/**
 * Whether the saves of an active session fail in a way its next worker can
 * go on from: a reason that holds work back is a person's to settle.
 */
function failsToSave(session: SessionRow): boolean {
  return (
    session.admissionState === "active" &&
    session.contextRestartRequestedAt === null &&
    !storedPendingReasonHoldsWork(session.checkpointPendingReason)
  );
}

const hasRepository = (session: SessionRow): boolean =>
  session.repositoryMode === "repository";

const toldForSec = (): SQL<number | null> =>
  sql<number | null>`extract(epoch FROM ${DB_NOW} - ${sessions.unsavedToldAt})`;

const past = (seconds: number | null | undefined, ms: number): boolean =>
  seconds != null && Number(seconds) * 1_000 >= ms;

/**
 * What a poll does about saves that keep failing, with no turn in line and
 * under the session lock its fence holds: the thread is told first, and once
 * the worker may go without them (`mayLeaveUnsaved`) it is told to, for a
 * person who waits for its seat (`asked`, a handover its poll reads) or
 * after `UNSAVED_RULES.unwaitedMs`. No sweep does this: a session
 * whose worker does not poll has no worker to send away. Unless workers are
 * sent away at all (`leaves`), the thread hears only that its work is not
 * being saved, which is no such telling and is not recorded as one.
 */
export async function unsavedAtPoll(
  tx: Database,
  notices: Pick<SessionThreadNotices, "tellNotSaved" | "tellSavesFailing">,
  { session, attempt }: Extract<Fenced, { outcome: "ok" }>,
  {
    asked,
    leaves = LEAVES_UNSAVED,
  }: { asked: boolean; leaves: boolean | undefined },
): Promise<{ leaveUnsaved: true } | null> {
  if (!failsToSave(session)) return null;
  const pending = session.checkpointPendingReason;
  if (
    pending === null &&
    !contextGap(session, await contextCoverage(tx, session))
  ) {
    return null;
  }
  const [facts] = await tx
    .select({
      idleForSec: idleForSec(),
      stayed: sql<boolean>`${stayedSinceLastTurn()}`,
      mayGo: sql<boolean>`${mayLeaveUnsaved()}`,
    })
    .from(workerLaunches)
    .innerJoin(sessions, eq(sessions.executionId, workerLaunches.executionId))
    .where(eq(workerLaunches.executionId, attempt.executionId))
    .limit(1);
  if (facts === undefined) return null;
  if (session.unsavedToldAt === null) {
    const tellAfterMs = TOLD_SOON.includes(pending)
      ? UNSAVED_RULES.tellAfterMs
      : UNSAVED_RULES.tellWaitingAfterMs;
    if (!facts.stayed && !past(facts.idleForSec, tellAfterMs)) return null;
    const stretch = {
      sessionId: session.id,
      pointerRevision: session.checkpointRevision,
      unsavedTurn: session.unsavedTurnSequence,
      repository: hasRepository(session),
    };
    if (!leaves) {
      await notices.tellNotSaved(tx, {
        ...stretch,
        tooLarge:
          pending === checkpointBlockReasonSchema.enum.workspace_too_large,
      });
      return null;
    }
    const told = await notices.tellSavesFailing(tx, stretch);
    const toldAt = told === "undelivered" ? await inInbox(tx, session) : told;
    if (toldAt !== null) {
      await tx
        .update(sessions)
        .set({ unsavedToldAt: toldAt })
        .where(eq(sessions.id, session.id));
    }
    return null;
  }
  // Told by a later release, which this one was gone back to from.
  if (!leaves) return null;
  return facts.mayGo &&
    (asked || past(facts.idleForSec, UNSAVED_RULES.unwaitedMs))
    ? { leaveUnsaved: true }
    : null;
}

/**
 * The telling no thread has, in the console's inbox of whoever the last
 * turn's work was for, once a stretch. When it counts as told: once one of
 * them has seen it, or from when it was put there after
 * `UNSAVED_RULES.unseenMs`, which is also how it ends when there is no one
 * to tell; null until then.
 */
async function inInbox(tx: Database, session: SessionRow) {
  const [told] = await tx
    .select({
      id: sessionEndings.receiptId,
      at: sql<Date | null>`COALESCE(
        (SELECT min(n.seen_at) FROM session_ending_notices n
          WHERE n.receipt_id = ${sessionEndings.receiptId}),
        CASE WHEN ${sessionEndings.createdAt} <= ${fromDbNow(-UNSAVED_RULES.unseenMs)}
          THEN ${sessionEndings.createdAt} END)`.mapWith(
        sessionEndings.createdAt,
      ),
    })
    .from(sessionEndings)
    .innerJoin(sessions, eq(sessions.id, sessionEndings.sessionId))
    .where(and(eq(sessions.id, session.id), savesStillFail()))
    .limit(1);
  if (told !== undefined) return told.at;
  const { lastRanTurn, unsavedTurn } = await contextCoverage(tx, session);
  // No turn ran since the last telling or fresh start (`savesStillFail`):
  // there is no one's work to tell of, and waiting would keep the seat.
  if (
    lastRanTurn === null ||
    lastRanTurn <=
      Math.max(unsavedTurn ?? 0, session.contextResetTurnSequence ?? 0)
  ) {
    return dbNow(tx);
  }
  const [turn] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(eq(turns.sessionId, session.id), eq(turns.sequence, lastRanTurn)),
    );
  if (turn === undefined) return null;
  const receiptId = randomUUID();
  await tx.insert(sessionEndings).values({
    receiptId,
    sessionId: session.id,
    turnId: turn.id,
    openPushIds: [],
    work: [],
    toldAt: DB_NOW,
    nextLookAt: null,
    createdAt: DB_NOW,
  });
  const people = await askersOf(tx, turn.id);
  if (people.length > 0) {
    await tx.insert(sessionEndingNotices).values(
      people.map(({ as, userId }) => ({
        receiptId,
        userId,
        askedAs: as,
        way: "inbox" as const,
      })),
    );
  }
  return null;
}

/**
 * Records, in the release of a worker that went without its last save, that
 * the session goes on from its last checkpoint: the session row's part, for
 * the caller to write with the rest. The stream and the thread are told
 * here. Null, and nothing written, unless the worker names the last turn
 * that ran under a lease it still holds, none is open or of unknown outcome,
 * and the thread was told `UNSAVED_RULES.toldMs` ago: the release then
 * leaves the turn uncovered, and a person decides.
 */
export async function leaveUnsaved(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueUnsavedWorkNotice">,
  fenced: Fenced,
  { fence, unsaved, pauseControlId, now }: ReleaseInput,
): Promise<Partial<typeof sessions.$inferInsert> | null> {
  if (unsaved === undefined || pauseControlId !== undefined) return null;
  if (fenced.outcome !== "ok") return null;
  const { session } = fenced;
  if (!failsToSave(session) || session.unsavedToldAt === null) return null;
  const { lastRanTurn } = await contextCoverage(tx, session);
  if (lastRanTurn === null || String(lastRanTurn) !== unsaved.turnId) {
    return null;
  }
  const [open] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        inArray(turns.status, [...OPEN_TURN_STATUSES, "outcome_unknown"]),
        sql`NOT (${turns.status} = 'outcome_unknown' AND ${leftUnknown('"turns"')})`,
      ),
    )
    .limit(1);
  if (open !== undefined) return null;
  const [told] = await tx
    .select({ forSec: toldForSec() })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  if (!past(told?.forSec, UNSAVED_RULES.toldMs)) return null;
  const savedAt = await savedAtOf(tx, session);
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: UNSAVED_WORK_DROPPED_SUBTYPE,
      saved_at: savedAt?.toISOString() ?? null,
      reason: unsaved.reason,
    },
    turnRowId: null,
    attemptId: fence.attemptId,
    now,
  });
  await notices.enqueueUnsavedWorkNotice(tx, {
    sessionId: session.id,
    turnSequence: lastRanTurn,
    savedAt,
    repository: hasRepository(session),
  });
  return {
    unsavedTurnSequence: lastRanTurn,
    checkpointPendingReason: null,
    checkpointPendingAttemptId: null,
    ...UNSAVED_TOLD_CLEARED,
  };
}

/** Once `leaveUnsaved`'s transaction has committed. */
export function logLeftUnsaved(
  logger: StructuredLogger | undefined,
  { fence, unsaved }: ReleaseInput,
): void {
  logger?.warn("Idle worker went without what it could not save", {
    session_id: fence.sessionId,
    attempt_id: fence.attemptId,
    reason: unsaved?.reason,
    metric: "unsaved_releases_total",
    value: 1,
  });
}
