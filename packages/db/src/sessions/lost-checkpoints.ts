import { eq, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { receipts, sessions, unassignedSessions } from "../schema.ts";
import { CONTEXT_RESTART_CLEARED } from "./context-restart.ts";
import { openDrainReceipt } from "./drain.ts";
import type { SessionRow } from "./fence.ts";
import { RESTORE_FAILURES_CLEARED } from "./restore-failures.ts";
import { openResumeReceipt } from "./resume-control.ts";
import { recordEvent, recordStatus } from "./session-events.ts";

/** Why forgetLostCheckpoints holds a session, in its status and system events. */
export const CHECKPOINT_OBJECTS_LOST_REASON = "checkpoint_objects_lost";

const LOST_CHECKPOINT_RECEIPT_ERROR = {
  code: "RECOVERY_REQUIRED",
  message:
    "the object store lost the session's checkpoints; an operator recovery decision is required",
} as const;

/**
 * A session whose restore point the object store lost waits in
 * recovery_required with its input kept, and its open pause or resume
 * receipt fails. The caller holds the session row and has marked its
 * checkpoints collected.
 */
export async function holdForLostCheckpoints(
  tx: Database,
  session: SessionRow,
  now: Date,
): Promise<void> {
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: LOST_CHECKPOINT_RECEIPT_ERROR,
      updatedAt: now,
    })
    .where(or(openDrainReceipt(session.id), openResumeReceipt(session.id)));
  // Retired the way start_fresh retires a pointer, but with no turn
  // forgiven: every turn that ran is now a context gap, so the claim
  // gate, resume and each recovery decision judge the session as having
  // no restore point, whichever state a later decision leaves it in.
  await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      status: "failed",
      admissionState: "recovery_required",
      contextResetCheckpointRevision: session.checkpointRevision,
      checkpointFallbackRevision: null,
      checkpointRestoreAttemptId: null,
      // The failing restores were of a checkpoint that is retired now.
      ...RESTORE_FAILURES_CLEARED,
      // Its workspace is lost with it, and a restart asked for before the
      // loss is the operator's decision now.
      ...CONTEXT_RESTART_CLEARED,
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: CHECKPOINT_OBJECTS_LOST_REASON,
      retired_checkpoint_revision: session.checkpointRevision,
    },
    turnRowId: null,
    now,
  });
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "failed",
    extra: {
      admission_state: "recovery_required",
      reason: CHECKPOINT_OBJECTS_LOST_REASON,
    },
    turnRowId: null,
    now,
  });
}
