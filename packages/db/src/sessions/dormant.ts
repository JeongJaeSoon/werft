import type { AdmissionState } from "@werft-ai/contracts";
import {
  storedPendingReasonBlocks,
  storedPendingReasonHoldsWork,
} from "@werft-ai/platform";
import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { pauseBlocker } from "./pause-control.ts";
import { hasRestorePoint } from "./pause-policy.ts";

/** The admission states a task's time rules set it aside from. */
const SETS_ASIDE_FROM: readonly AdmissionState[] = [
  "active",
  "paused",
  "stopped",
];

/** What a task's time rules read of a session, under its lock. */
export type TimeRuleFacts = {
  /** It has closing rules and no closed reason. */
  task: boolean;
  admissionState: AdmissionState;
  /**
   * Which of its days ran out since its last activity: its idle days, else
   * its quiet days once it reached its limits, else neither.
   */
  due: "idle" | "quiet" | "none";
  /** Its turn furthest along that has not ended, if any. */
  turn: "running" | "queued" | "none";
  /** An execution is bound to it, or it runs on a legacy pod. */
  bound: boolean;
  /**
   * Nothing is lost if its workspace goes: active, its checkpoint covers the
   * last turn that ran (or none ran); stopped, it resumes as it is; paused,
   * its pause already stood on one.
   */
  restorable: boolean;
  /** Set aside already. */
  dormant: boolean;
};

/**
 * What a task's time rules do with a session: set it aside, close it (one
 * left to a recovery decision nobody made), leave it because its workspace
 * holds work no checkpoint has (counted, so the volumes it keeps show), or
 * leave it.
 */
export type TimeRuleVerdict = "set_aside" | "close" | "unrestorable" | "hold";

export function timeRuleVerdict(facts: TimeRuleFacts): TimeRuleVerdict {
  if (!facts.task || facts.due === "none" || facts.turn === "running") {
    return "hold";
  }
  if (facts.admissionState === "recovery_required") {
    // Its full idle days to decide; input queued behind the decision does
    // not hold it, and only once its execution is seen gone.
    return facts.due === "idle" && !facts.bound ? "close" : "hold";
  }
  if (
    !SETS_ASIDE_FROM.includes(facts.admissionState) ||
    facts.turn === "queued" ||
    facts.dormant ||
    facts.bound
  ) {
    return "hold";
  }
  return facts.restorable ? "set_aside" : "unrestorable";
}

/**
 * A turn queued for a session, or its resume, brings it back from being set
 * aside: it counts as open work again and keeps its workspace. In the
 * transaction that queues the turn or resumes it, so a set-aside session
 * never has one queued or running.
 */
export async function wakeDormant(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await tx
    .update(sessions)
    .set({ dormantSince: null })
    .where(and(eq(sessions.id, sessionId), isNotNull(sessions.dormantSince)));
}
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

/**
 * Whether the workspace volume of a task set aside may go, judged under the
 * session's lock the caller holds: its next turn restores its checkpoint on
 * a new volume, so with none to restore, the volume is all there is of its
 * work. Unbound: set aside only with no execution, and a launch since then
 * holds a slot. The mark is judged again, as when it was set: a release
 * before the mark queues turns without clearing it, so one whose checkpoint
 * no longer covers its work is woken here, as that turn would have done.
 */
/** What the reclaim of an active session's workspace reads of its row. */
const RECLAIM_FACTS = {
  id: sessions.id,
  admissionState: sessions.admissionState,
  checkpointFallbackRevision: sessions.checkpointFallbackRevision,
  checkpointPendingReason: sessions.checkpointPendingReason,
  checkpointRevision: sessions.checkpointRevision,
  contextResetCheckpointRevision: sessions.contextResetCheckpointRevision,
  unsavedTurnSequence: sessions.unsavedTurnSequence,
  dormantSince: sessions.dormantSince,
  executionId: sessions.executionId,
  pauseReason: sessions.pauseReason,
  podId: sessions.podId,
  restoreFailureCount: sessions.restoreFailureCount,
  updatedAt: sessions.updatedAt,
};

export async function setAsideReclaimable(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [session] = await tx
    .select(RECLAIM_FACTS)
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (session?.admissionState !== "active" || session.dormantSince === null) {
    return false;
  }
  if (!(await activeRestorable(tx, session))) {
    await wakeDormant(tx, session.id);
    return false;
  }
  return (
    hasRestorePoint(session) &&
    session.podId === null &&
    session.executionId === null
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
 * that already failed: one stops before it clears the tree it replaces, and
 * that tree may be the only whole copy. Nor with input queued, as a task is
 * not set aside with it: a launch is owed the volume. The row's last change
 * stands for the worker leaving, which stamps it: a later change only keeps
 * the volume longer.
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
    session.updatedAt.getTime() > now.getTime() - ttlMs ||
    session.restoreFailureCount !== 0 ||
    session.podId !== null ||
    session.executionId !== null ||
    !hasRestorePoint(session) ||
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
  return sql`(${sessions.admissionState} = 'active' AND ${sessions.checkpointRevision} IS NOT NULL AND ${sessions.executionId} IS NULL AND ${sessions.podId} IS NULL AND ${sessions.restoreFailureCount} = 0 AND ${sessions.updatedAt} <= ${before})`;
}

/**
 * Neither stopped nor paused, the sessions the reclaim pass keeps without
 * a claim: all but a task set aside with a checkpoint (setAsideReclaimable).
 */
export function keptWithoutClaim(): SQL {
  return sql`(${sessions.admissionState} NOT IN ('stopped', 'paused') AND NOT (${sessions.admissionState} = 'active' AND ${sessions.dormantSince} IS NOT NULL AND ${sessions.checkpointRevision} IS NOT NULL))`;
}
