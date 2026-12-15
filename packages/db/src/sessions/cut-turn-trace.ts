import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, receipts, turns, workerCredentials } from "../schema.ts";

/**
 * Whether turn `turnSequence` of the session left a trace of having reached
 * outside, from the records written before each such call went out: the
 * turn's mark of a call let out to an address the workspace allows
 * (forward-allowed-turn.ts), or an accepted `call_mcp` receipt naming the
 * turn (a GitHub tool that writes at once, a workspace MCP server's tool).
 * A refused call left none. False says the turn reached nothing only of a
 * turn whose calls were all answered by a release that writes the mark. A
 * turn that is not found is not known to have reached nothing: true.
 */
export async function cutTurnLeftTrace(
  tx: Database,
  input: { ownerId: string; sessionId: string; turnSequence: number },
): Promise<boolean> {
  const { ownerId, sessionId, turnSequence } = input;
  const [turn] = await tx
    .select({
      forwardAllowedAt: turns.forwardAllowedAt,
      createdAt: turns.createdAt,
    })
    .from(turns)
    .where(
      and(eq(turns.sessionId, sessionId), eq(turns.sequence, turnSequence)),
    )
    .limit(1);
  if (turn === undefined || turn.forwardAllowedAt !== null) return true;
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
  return call !== undefined;
}

/**
 * Whether the calls of the attempt the turn ran on went out with its
 * `egress_report` token, so a call let out would have marked the turn: the
 * worker's own bind held the token (`start_bound_at`), and no `/forward` or
 * bind from another address revoked it. A worker whose bind failed, or an
 * older one that binds on its first `/forward`, may have sent calls that
 * marked nothing. Not when the attempt is not found.
 */
export async function cutTurnTokenHeld(
  tx: Database,
  input: { ownerId: string; sessionId: string; turnRowId: number },
): Promise<boolean> {
  const { ownerId, sessionId, turnRowId } = input;
  const [held] = await tx
    .select({ attemptId: attempts.id, startedAt: attempts.startedAt })
    .from(turns)
    .innerJoin(
      attempts,
      and(
        eq(attempts.id, turns.attemptId),
        eq(attempts.sessionId, turns.sessionId),
      ),
    )
    .where(
      and(
        eq(turns.id, turnRowId),
        eq(turns.sessionId, sessionId),
        sql`EXISTS (SELECT 1 FROM ${workerCredentials} WHERE ${workerCredentials.attemptId} = ${attempts.id} AND ${workerCredentials.purpose} = 'egress_report' AND ${workerCredentials.startBoundAt} IS NOT NULL)`,
      ),
    )
    .limit(1);
  if (held === undefined) return false;
  const [moved] = await tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, ownerId),
        gte(receipts.createdAt, held.startedAt),
        eq(receipts.operation, "revoke_egress_token"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
        sql`${receipts.result}->>'attempt_id' = ${held.attemptId}`,
      ),
    )
    .limit(1);
  return moved === undefined;
}
