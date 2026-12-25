import { WORKSPACE_STARTED_OVER_SUBTYPE } from "@werft-ai/contracts";
import { isRestoreRefusedReason } from "@werft-ai/runtime-core";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, checkpoints, sessions, workerLaunches } from "../schema.ts";
import type { AttemptRow, SessionRow } from "./fence.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import {
  RESTORE_FAILURE_LIMIT,
  RESTORE_FAILURES_CLEARED,
} from "./restore-failures.ts";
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
 * Whether the pointer's workspace is known to be past bringing back: it was
 * being brought back alone, and each of the workers that stopped the session
 * ended saying the checkpoint is damaged. A count of failures says no such
 * thing. A worker that went away, a setting that refuses it and a store that
 * is down fail the same way over a sound checkpoint, so anything but this
 * leaves the checkpoint to be tried again.
 */
export async function workspaceDamaged(
  tx: Database,
  session: Pick<
    SessionRow,
    "id" | "restoreFailureCount" | "workspaceRestoreRevision"
  >,
): Promise<boolean> {
  if (
    session.workspaceRestoreRevision === null ||
    session.restoreFailureCount < RESTORE_FAILURE_LIMIT
  ) {
    return false;
  }
  const last = await tx
    .select({ endReason: attempts.endReason })
    .from(attempts)
    .where(eq(attempts.sessionId, session.id))
    .orderBy(desc(attempts.leaseEpoch))
    .limit(RESTORE_FAILURE_LIMIT);
  return (
    last.length === RESTORE_FAILURE_LIMIT &&
    last.every(({ endReason }) =>
      isRestoreRefusedReason("CHECKPOINT_DAMAGED", endReason ?? ""),
    )
  );
}

const namesWorkspace = (session: SessionRow) =>
  hasRestorePoint(session) || session.workspaceRestoreRevision !== null;

/**
 * What a claim says of the session's volume. With nothing named to write over
 * a stale one, a checkpoint that is still there was left out as damaged.
 */
export async function volumeOf(
  tx: Database,
  session: SessionRow,
): Promise<{ workspaceStale?: true; workspaceDamaged?: true }> {
  if (!(await volumeIsStale(tx, session))) return {};
  return {
    workspaceStale: true,
    ...(!namesWorkspace(session) &&
    (await pointerWorkspace(tx, session)) !== null
      ? { workspaceDamaged: true }
      : {}),
  };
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
    namesWorkspace(session)
  ) {
    return;
  }
  const kept = await pointerWorkspace(tx, session);
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: WORKSPACE_STARTED_OVER_SUBTYPE,
      attempt_id: attempt.id,
      ...(kept === null ? {} : { checkpoint_damaged: true }),
    },
    turnRowId: null,
    now,
  });
}
