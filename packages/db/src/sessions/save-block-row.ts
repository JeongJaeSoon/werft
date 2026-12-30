import {
  type CheckpointBlockReason,
  checkpointBlockReasonSchema,
  type SaveBlock,
  saveBlockOf,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type CheckpointStateInput,
  transcriptLimitReachedEvent,
} from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import {
  REFUSED_WHEN_QUIET,
  settleBackgroundStops,
} from "./background-stop.ts";
import { type Fenced, fencedSession, type SessionRow } from "./fence.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { recordEvent } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

type Held = Pick<
  SessionRow,
  "checkpointPendingReason" | "checkpointPendingCause"
>;

type Refused = Pick<Extract<Fenced, { outcome: "ok" }>, "session" | "attempt">;

type RefusedState = CheckpointStateInput &
  Required<Pick<CheckpointStateInput, "pendingReason">>;

/**
 * The pending reason as the API says it. One a newer build recorded reads as
 * unknown after a rollback rather than failing the whole detail.
 */
export function publicPendingReason(
  { id, checkpointPendingReason: stored }: SessionRow,
  logger: StructuredLogger | undefined,
): CheckpointBlockReason | "unknown" | null {
  if (stored === null) return null;
  const parsed = checkpointBlockReasonSchema.safeParse(stored);
  if (parsed.success) return parsed.data;
  logger?.warn("Stored checkpoint pending reason is unknown", {
    session_id: id,
    checkpoint_pending_reason: stored,
  });
  return "unknown";
}

/** Why the session's work cannot be saved now; null when nothing holds it. */
export const saveBlockOfRow = (session: Held): SaveBlock | null =>
  saveBlockOf(session.checkpointPendingReason, session.checkpointPendingCause);

export const saveCauseTold = (session: Held): boolean =>
  session.checkpointPendingCause?.told === true;

/**
 * The cause to record with a pending reason. One the thread was told of stays
 * told while the same is reported again. A remote that gave no answer to a
 * worker whose calls are refused (`egressStopped`) was not asked, which
 * waiting does not mend.
 */
async function recordedCause(
  tx: Database,
  { session, attempt }: Refused,
  { pendingReason, preparation }: RefusedState,
): Promise<Held["checkpointPendingCause"]> {
  const reported = saveBlockOf(
    pendingReason,
    preparation?.status === "rejected" ? preparation.cause : undefined,
  );
  if (reported === null) return null;
  const barred =
    attempt.stopAskedAt !== null &&
    reported.kind === "submodule_remote_silent" &&
    (await tx.$count(
      turns,
      and(
        eq(turns.sessionId, session.id),
        eq(turns.attemptId, attempt.id),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )) === 0;
  const block: SaveBlock = barred
    ? { ...reported, kind: "submodule_remote_barred" }
    : reported;
  const before = saveBlockOfRow(session);
  return saveCauseTold(session) &&
    before?.kind === block.kind &&
    before.path === block.path
    ? { ...block, told: true }
    : block;
}

/**
 * Records why the session's work is not saved, under the fence. The reason is
 * announced when it is first recorded, not on every turn that reports it
 * again. Returns the row written, for the caller to check.
 */
export async function recordPendingReason(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueCheckpointRefusalNotices">,
  told: OutsideStopParticipation,
  fenced: Refused,
  input: RefusedState,
): Promise<{ id: string }[]> {
  const { session } = fenced;
  const { fence, now, pendingReason } = input;
  if (session.checkpointPendingReason !== pendingReason) {
    if (
      pendingReason === "transcript_too_large" ||
      pendingReason === "transcript_part_too_large"
    ) {
      await recordEvent(tx, {
        sessionId: fence.sessionId,
        type: "system",
        payload: transcriptLimitReachedEvent(pendingReason),
        turnRowId: null,
        attemptId: fence.attemptId,
        now,
      });
    }
    await notices.enqueueCheckpointRefusalNotices(tx, input, {
      sessionId: fence.sessionId,
      pointerRevision: session.checkpointRevision ?? -1,
    });
    // Whether work runs behind the turn changed, with no event of it.
    await notifyAfterCommit(tx, "session_events", fence.sessionId);
  }
  if (REFUSED_WHEN_QUIET.includes(pendingReason)) {
    const { attemptId } = fence;
    await settleBackgroundStops(tx, told, { attemptId, at: now });
  }
  return tx
    .update(sessions)
    .set({
      checkpointPendingReason: pendingReason,
      checkpointPendingCause: await recordedCause(tx, fenced, input),
      checkpointPendingAttemptId: fence.attemptId,
      updatedAt: now,
    })
    .where(fencedSession(fence))
    .returning({ id: sessions.id });
}
