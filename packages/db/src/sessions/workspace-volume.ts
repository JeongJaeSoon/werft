import { WORKSPACE_STARTED_OVER_SUBTYPE } from "@werft-ai/contracts";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, checkpoints, sessions, workerLaunches } from "../schema.ts";
import type { AttemptRow, SessionRow } from "./fence.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { RESTORE_FAILURES_CLEARED } from "./restore-failures.ts";
import { recordEvent } from "./session-events.ts";

/**
 * Whether the session's own volume is behind its workspace: the last worker
 * that started ran on another one, a warm launch's, which went with its Pod.
 * What the volume holds is then no workspace to go on from, whatever the claim
 * restores. The mark moves to each attempt a claim opens until one starts, so
 * an attempt it does not name was opened by a control-host that knows no mark
 * and let its worker go on from the volume: that one is the workspace again.
 */
export async function volumeIsStale(
  tx: Database,
  session: Pick<SessionRow, "id" | "workspaceAwayAttemptId">,
): Promise<boolean> {
  if (session.workspaceAwayAttemptId === null) return false;
  const [last] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .where(eq(attempts.sessionId, session.id))
    .orderBy(desc(attempts.leaseEpoch))
    .limit(1);
  return last?.id === session.workspaceAwayAttemptId;
}

/**
 * The pointer, when its checkpoint still has its objects: what a stale volume
 * is written over with once the conversation is given up. Null otherwise.
 */
export async function pointerWorkspace(
  tx: Database,
  session: Pick<SessionRow, "id" | "checkpointRevision">,
): Promise<number | null> {
  if (session.checkpointRevision === null) return null;
  const [kept] = await tx
    .select({ revision: checkpoints.revision })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.checkpointRevision),
        isNull(checkpoints.collectedAt),
      ),
    )
    .limit(1);
  return kept?.revision ?? null;
}

/**
 * The attempt's worker has started up, under the session lock its fence
 * holds: the startups that failed before it no longer count, and the
 * workspace is on the volume it runs on. One that took the place of a stale
 * volume with no checkpoint to bring back started over, which is said once.
 */
export async function startSucceeded(
  tx: Database,
  { session, attempt }: { session: SessionRow; attempt: AttemptRow },
  now: Date,
): Promise<void> {
  await tx
    .update(sessions)
    .set({
      ...RESTORE_FAILURES_CLEARED,
      workspaceAwayAttemptId: sql`(SELECT ${attempt.id}::text FROM ${workerLaunches}
        WHERE ${workerLaunches.executionId} = ${attempt.executionId}
          AND ${workerLaunches.warm})`,
    })
    .where(eq(sessions.id, session.id));
  if (
    session.workspaceAwayAttemptId !== attempt.id ||
    hasRestorePoint(session) ||
    session.workspaceRestoreRevision !== null
  ) {
    return;
  }
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: WORKSPACE_STARTED_OVER_SUBTYPE,
      attempt_id: attempt.id,
    },
    turnRowId: null,
    now,
  });
}
