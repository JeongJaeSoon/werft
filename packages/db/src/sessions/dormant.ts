import type { AdmissionState } from "@werft-ai/contracts";
import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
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
 * A turn queued for a session brings it back from being set aside: it
 * counts as open work again and keeps its workspace. In the transaction that
 * queues the turn, so a set-aside session never has one queued or running.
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
 * Whether the workspace volume of a task set aside may go: its next turn
 * restores its checkpoint on a new volume, so with none to restore, the
 * volume is all there is of its work. Unbound: set aside only with no
 * execution, and a launch since then holds a slot.
 */
export function setAsideReclaimable(
  session: Parameters<typeof hasRestorePoint>[0] & {
    admissionState: AdmissionState;
    dormantSince: Date | null;
    podId: string | null;
    executionId: string | null;
  },
): boolean {
  return (
    session.admissionState === "active" &&
    session.dormantSince !== null &&
    hasRestorePoint(session) &&
    session.podId === null &&
    session.executionId === null
  );
}

/**
 * Neither stopped nor paused, the sessions the reclaim pass keeps without
 * a claim: all but a task set aside with a checkpoint (setAsideReclaimable).
 */
export function keptWithoutClaim(): SQL {
  return sql`(${sessions.admissionState} NOT IN ('stopped', 'paused') AND NOT (${sessions.admissionState} = 'active' AND ${sessions.dormantSince} IS NOT NULL AND ${sessions.checkpointRevision} IS NOT NULL))`;
}
