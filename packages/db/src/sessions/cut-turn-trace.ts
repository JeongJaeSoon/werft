import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, receipts, turns } from "../schema.ts";

/**
 * Which trace turn `turnSequence` of the session left of having reached
 * outside, from the records written before each such call went out, or null
 * for none: the turn's mark of a call let out to an address the workspace
 * allows (forward-allowed-turn.ts); its attempt's mark of one, a turn open
 * or not, since a connection opened then may have carried the turn's calls
 * unmarked; or an accepted `call_mcp` receipt naming the turn (a GitHub tool
 * that writes at once, a workspace MCP server's tool). A refused call left
 * none. Null says the turn reached nothing only of a turn whose calls were
 * all answered by a release that writes the marks. A turn or attempt that is
 * not found is not known to have reached nothing: a trace.
 */
export type CutTurnTrace =
  | "turn_unknown"
  | "turn_marked"
  | "attempt_unknown"
  | "attempt_marked"
  | "call_mcp";

export async function cutTurnTrace(
  tx: Database,
  input: { ownerId: string; sessionId: string; turnSequence: number },
): Promise<CutTurnTrace | null> {
  const { ownerId, sessionId, turnSequence } = input;
  const [turn] = await tx
    .select({
      forwardAllowedAt: turns.forwardAllowedAt,
      createdAt: turns.createdAt,
      attemptId: attempts.id,
      attemptForwardAllowedAt: attempts.forwardAllowedAt,
    })
    .from(turns)
    .leftJoin(
      attempts,
      and(
        eq(attempts.id, turns.attemptId),
        eq(attempts.sessionId, turns.sessionId),
      ),
    )
    .where(
      and(eq(turns.sessionId, sessionId), eq(turns.sequence, turnSequence)),
    )
    .limit(1);
  if (turn === undefined) return "turn_unknown";
  if (turn.forwardAllowedAt !== null) return "turn_marked";
  if (turn.attemptId === null) return "attempt_unknown";
  if (turn.attemptForwardAllowedAt !== null) return "attempt_marked";
  // receipts has no index on its session; the owner's, from when the turn
  // was queued, keeps the read to the rows written since.
  const [call] = await tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, ownerId),
        gte(receipts.createdAt, turn.createdAt),
        eq(receipts.operation, "call_mcp"),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
        sql`${receipts.targetRef}->>'turn_id' = ${String(turnSequence)}`,
      ),
    )
    .limit(1);
  return call === undefined ? null : "call_mcp";
}
