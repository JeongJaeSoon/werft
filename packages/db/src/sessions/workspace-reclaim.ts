import { randomUUID } from "node:crypto";
import {
  storedPendingReasonBlocks,
  storedPendingReasonHoldsWork,
  WORKER_LEASE_LOST_END_REASON,
} from "@werft-ai/platform";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns } from "../schema.ts";
import { pauseBlocker } from "./pause-control.ts";
import { hasRestorePoint } from "./pause-policy.ts";

/**
 * Whether nothing is lost if an active session's workspace goes: no capture
 * failure holds work, and its checkpoint covers the last turn that ran (as
 * closeAtomic refuses an active session with no drainer).
 */
export async function activeRestorable(
  tx: Database,
  session: Parameters<typeof pauseBlocker>[1],
): Promise<boolean> {
  return (
    !(
      storedPendingReasonHoldsWork(session.checkpointPendingReason) &&
      !storedPendingReasonBlocks(session.checkpointPendingReason)
    ) && (await pauseBlocker(tx, session, { closing: true })) === null
  );
}

/** What the reclaim of an active session's workspace reads of its row. */
const RECLAIM_FACTS = {
  id: sessions.id,
  admissionState: sessions.admissionState,
  checkpointFallbackRevision: sessions.checkpointFallbackRevision,
  checkpointPendingReason: sessions.checkpointPendingReason,
  checkpointRevision: sessions.checkpointRevision,
  contextResetCheckpointRevision: sessions.contextResetCheckpointRevision,
  unsavedTurnSequence: sessions.unsavedTurnSequence,
  executionId: sessions.executionId,
  pauseReason: sessions.pauseReason,
  podId: sessions.podId,
  restedAt: sessions.restedAt,
  restoreFailureCount: sessions.restoreFailureCount,
  updatedAt: sessions.updatedAt,
};

/**
 * When a session with no worker came to rest: its last worker left, or it was
 * stopped without one. Kept by a trigger (sessions_track_rested_at), so what
 * else changes the row meanwhile moves nothing. One that rested before the
 * column reads its last change, which is never earlier.
 */
export const restedAt = (): SQL =>
  sql`coalesce(${sessions.restedAt}, ${sessions.updatedAt})`;

/**
 * The ends of a worker that went away, which say nothing of the checkpoint it
 * was restoring.
 */
const WENT_AWAY: readonly string[] = [
  WORKER_LEASE_LOST_END_REASON,
  "execution_gone",
  "lease_expired",
  "requester_disabled",
];

/**
 * Whether each of the session's failed restores ended with its worker going
 * away. Any other end may be of the checkpoint, and a restore stops before it
 * clears the tree it replaces: that tree may be the only whole copy.
 */
async function restoresOnlyCutOff(
  tx: Database,
  session: Pick<typeof sessions.$inferSelect, "id" | "restoreFailureCount">,
): Promise<boolean> {
  const failures = session.restoreFailureCount;
  if (failures === 0) return true;
  const last = await tx
    .select({ endReason: attempts.endReason })
    .from(attempts)
    .where(eq(attempts.sessionId, session.id))
    .orderBy(desc(attempts.leaseEpoch))
    .limit(failures);
  return (
    last.length === failures &&
    last.every(({ endReason }) => WENT_AWAY.includes(endReason ?? ""))
  );
}

/**
 * Whether the workspace volume of an active session no worker has served
 * for `ttlMs` before `now` may go, judged under the session's lock the
 * caller holds. Without `ttlMs`, never.
 * Its next input restores its checkpoint on a new volume, so the volume
 * stays wherever that restore could come back short: no restore point, a
 * checkpoint short of the last turn that ran (a capture refused or never
 * finished), a turn running, a capture failure that holds work, or a restore
 * the checkpoint may have failed (restoresOnlyCutOff). Nor with input
 * queued: a launch is owed the volume.
 */
export async function detachedReclaimable(
  tx: Database,
  sessionId: string,
  now: Date,
  ttlMs: number | undefined,
): Promise<boolean> {
  if (ttlMs === undefined) return false;
  const [session] = await tx
    .select(RECLAIM_FACTS)
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (
    session?.admissionState !== "active" ||
    (session.restedAt ?? session.updatedAt).getTime() > now.getTime() - ttlMs ||
    session.podId !== null ||
    session.executionId !== null ||
    !hasRestorePoint(session) ||
    !(await restoresOnlyCutOff(tx, session)) ||
    !(await activeRestorable(tx, session))
  ) {
    return false;
  }
  const [queued] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")))
    .limit(1);
  return queued === undefined;
}

/**
 * detachedReclaimable as far as the row alone tells, for the reclaim pass to
 * pick its candidates without a lock.
 */
export function detachedSince(before: SQL): SQL {
  return sql`(${sessions.admissionState} = 'active' AND ${sessions.checkpointRevision} IS NOT NULL AND ${sessions.executionId} IS NULL AND ${sessions.podId} IS NULL AND ${restedAt()} <= ${before})`;
}

/**
 * Opens an attempt at removing the session's workspace, under a claim id of
 * its own. A retry names no `workspaceId`: the first attempt's stands.
 */
export async function openReclaimAttempt(
  tx: Database,
  sessionId: string,
  attempt: { at: Date; workspaceId?: string },
): Promise<string> {
  const claimId = randomUUID();
  await tx
    .update(sessions)
    .set({
      workspaceReclaimClaimedAt: attempt.at,
      workspaceReclaimId: claimId,
      workspaceReclaimWorkspaceId: attempt.workspaceId,
    })
    .where(eq(sessions.id, sessionId));
  return claimId;
}
