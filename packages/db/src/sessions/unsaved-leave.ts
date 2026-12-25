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
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { checkpoints, sessions, turns, workerLaunches } from "../schema.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import type { Fenced, SessionRow } from "./fence.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import { recordEvent } from "./session-events.ts";
import {
  idleForSec,
  mayLeaveUnsaved,
  stayedSinceLastTurn,
} from "./slot-room.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/** What stands in the way of these does not end by itself. */
const TOLD_SOON: readonly (string | null)[] = [
  null,
  checkpointBlockReasonSchema.enum.publish_failed,
  checkpointBlockReasonSchema.enum.workspace_too_large,
];

/**
 * `unsavedToldAt` is when the thread was told that work which cannot be
 * saved is given up. Cleared once a checkpoint commits and at each claim, and set again
 * only once a poll of a later stretch tells the thread anew.
 */
export const UNSAVED_TOLD_CLEARED = { unsavedToldAt: null } as const;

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
    };
    if (!leaves) {
      await notices.tellNotSaved(tx, {
        ...stretch,
        tooLarge:
          pending === checkpointBlockReasonSchema.enum.workspace_too_large,
        repository: session.repositoryMode === "repository",
      });
      return null;
    }
    const toldAt = await notices.tellSavesFailing(tx, stretch);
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

/** When the checkpoint the session goes on from was saved; null for none. */
async function savedAtOf(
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
