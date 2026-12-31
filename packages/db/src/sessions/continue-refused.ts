import { type ContinueRefusal, parseSessionId } from "@werft-ai/contracts";
import {
  storedPendingReasonHoldsWork,
  type TurnRecord,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { continuedTurn } from "./continued-turn.ts";
import { cutOffInputEdited } from "./cut-off-input.ts";
import { agentBudgetRefusesSession, agentIsDeleted } from "./runnable-gates.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

type Parts = {
  /** Whether the session's surface holds it stopped. */
  held: (db: Database, sessionId: string) => Promise<boolean>;
  sources: Pick<
    SessionSourceParticipation,
    "directSourceEditedSince" | "lockedDeletedSource"
  >;
};

/**
 * Why a [Continue] on the console of the session's cut-off turn is refused,
 * whoever presses, by the checks and in the order of `appendInputAtomic`.
 */
async function refusalOf(
  db: Database,
  sessionId: string,
  sequence: number,
  parts: Parts,
): Promise<ContinueRefusal | null> {
  const [session] = await db
    .select({
      id: sessions.id,
      workspaceId: sessions.workspaceId,
      agentReleaseId: sessions.agentReleaseId,
      handedByAgentId: sessions.handedByAgentId,
      takeoverRequiredAt: sessions.takeoverRequiredAt,
      sourceDeletedAt: sessions.sourceDeletedAt,
      checkpointPendingReason: sessions.checkpointPendingReason,
      contextRestartRequestedAt: sessions.contextRestartRequestedAt,
      contextResetTurnSequence: sessions.contextResetTurnSequence,
    })
    .from(sessions)
    .where(eq(sessions.id, parseSessionId(sessionId)))
    .limit(1);
  if (session === undefined) return null;
  if (session.handedByAgentId !== null) return "handed_work";
  if (await agentIsDeleted(db, session.agentReleaseId)) return "agent_deleted";
  if (session.takeoverRequiredAt !== null) return "requester_inactive";
  if (session.sourceDeletedAt !== null) return "source_deleted";
  if (await parts.held(db, sessionId)) return "emergency_stopped";
  if (await agentBudgetRefusesSession(db, session)) return "agent_budget_zero";
  if (storedPendingReasonHoldsWork(session.checkpointPendingReason)) {
    return "checkpoint_unavailable";
  }
  const lost = await continuedTurn(db, session, { sequence, onWeb: true });
  if ("outcome" in lost) {
    // No later turn goes on from it yet, or its notice would be down.
    return lost.outcome === "writer_unnamed"
      ? lost.outcome
      : "context_restarted";
  }
  const { workspaceId } = session;
  if (workspaceId === null) return null;
  const deleted = await parts.sources.lockedDeletedSource(db, {
    workspaceId,
    sessionId,
    sources: lost.sources,
    throughTurn: null,
  });
  if (deleted !== null) return "source_deleted";
  return (await cutOffInputEdited(
    db,
    { workspaceId, sessionId, sequence },
    parts.sources,
  ))
    ? "source_edited"
    : null;
}

/** Turns with whether the console may go on from one still cut off. */
export async function withContinueRefused<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
  parts: Parts,
): Promise<T[]> {
  return Promise.all(
    records.map(async (turn) =>
      turn.notices?.some(
        ({ name, standing }) => name === "cut_off" && standing === "up",
      )
        ? {
            ...turn,
            continue_refused: await refusalOf(
              db,
              sessionId,
              Number(turn.turn_id),
              parts,
            ),
          }
        : turn,
    ),
  );
}
