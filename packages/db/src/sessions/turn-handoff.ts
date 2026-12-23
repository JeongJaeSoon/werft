import { notifyAfterCommit } from "../commit-notices.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import type { turns } from "../schema.ts";
import { agentsMdAtHandOut } from "./agents-md-turns.ts";
import { cancelQueuedInput } from "./control-unit-of-work.ts";
import { deliveredTurnInput, type InputSources } from "./cut-off-input.ts";
import {
  type CutTurnRequesterParticipation,
  requesterStands,
} from "./cut-turn-retry.ts";
import { type AttemptRow, leaseHeld, type SessionRow } from "./fence.ts";
import { memoryAccessAtHandOut } from "./memory-turns.ts";
import { agentIsDeleted } from "./runnable-gates.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

export type HandoffSources = InputSources &
  Pick<SessionPlaceParticipation, "place"> &
  CutTurnRequesterParticipation;

/** Recheck the first delivery under the session lock. A redelivery repeats
 * the same attempt's decision, including its original memory access.
 */
export async function prepareTurnHandoff(
  tx: Database,
  sources: HandoffSources,
  {
    session,
    attempt,
    turn,
    redelivery,
    now,
  }: {
    session: SessionRow;
    attempt: AttemptRow;
    turn: typeof turns.$inferSelect;
    redelivery: boolean;
    now: Date;
  },
) {
  const delivered = await deliveredTurnInput(
    tx,
    {
      turn,
      attemptId: attempt.id,
      workspaceId: session.workspaceId,
      redelivery,
    },
    sources,
  );
  const memoryAccess = redelivery
    ? null
    : await memoryAccessAtHandOut(tx, { session, turn }, sources);
  const preface = await agentsMdAtHandOut(tx, session, turn, attempt.id);
  const revoked =
    !redelivery &&
    session.workspaceId !== null &&
    (turn.requesterKind !== null || turn.actorId !== null) &&
    !(await requesterStands(tx, session, turn, sources));
  // A source deletion can hold the input read past the end of the lease.
  if (!leaseHeld(attempt, await dbNow(tx))) return "lease_expired";
  if (!revoked) return { delivered, memoryAccess, preface };
  // One queued before deletions ended what waits lost no permission.
  await cancelQueuedInput(
    tx,
    session.id,
    (await agentIsDeleted(tx, session.agentReleaseId))
      ? { by: "agent deletion", now }
      : { by: "permission revocation", turnId: turn.id, now },
  );
  await notifyAfterCommit(tx, "session_events", session.id);
  return "revoked";
}
