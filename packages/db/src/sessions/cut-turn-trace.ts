import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  attempts,
  receipts,
  sessionPushes,
  turns,
  workerCredentials,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Which trace turn `turnSequence` of the session left of having reached
 * outside, from the records written before each such call went out, or null
 * for none: the turn's mark of a call let out to an address the workspace
 * allows (forward-allowed-turn.ts); its attempt's mark of one, a turn open
 * or not, since a connection opened then may have carried the turn's calls
 * unmarked; a push it sent to GitHub, however that ended; or an accepted
 * `call_mcp` receipt naming the turn (a GitHub tool that writes at once, a
 * workspace MCP server's tool). A refused call left none. Null says the turn
 * reached nothing only of a turn whose calls were all answered by a release
 * that writes the marks. A turn or attempt that is not found is not known to
 * have reached nothing: a trace.
 */
export type CutTurnTrace =
  | "turn_unknown"
  | "turn_marked"
  | "attempt_unknown"
  | "attempt_marked"
  | "pushed"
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
  const [push] = await tx
    .select({ id: sessionPushes.id })
    .from(sessionPushes)
    .where(
      and(
        eq(sessionPushes.sessionId, sessionId),
        eq(sessionPushes.turnSequence, turnSequence),
      ),
    )
    .limit(1);
  if (push !== undefined) return "pushed";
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

/**
 * Whether a run of the request cut-off turn `sequence` ran left such a trace:
 * its own, or that of a cut-off turn it went on from, whose request it is.
 */
export async function cutRequestLeftTrace(
  tx: Database,
  { sessionId, sequence }: { sessionId: string; sequence: number },
): Promise<boolean> {
  const runs = rowsOf<{ sequence: number; owner_id: string }>(
    await tx.execute(sql`
      WITH RECURSIVE ran AS (
        SELECT sequence, prepended_turn, prepend_skip_reason FROM turns
        WHERE session_id = ${sessionId}::uuid AND sequence = ${sequence}
        UNION ALL
        SELECT t.sequence, t.prepended_turn, t.prepend_skip_reason
        FROM ran JOIN turns t ON t.session_id = ${sessionId}::uuid
          AND t.sequence = ran.prepended_turn AND t.sequence < ran.sequence
        WHERE ran.prepend_skip_reason IN ('continuation', 'retry')
      )
      SELECT ran.sequence, s.owner_id FROM ran
      JOIN sessions s ON s.id = ${sessionId}::uuid
      ORDER BY ran.sequence DESC`),
  );
  for (const run of runs) {
    const trace = await cutTurnTrace(tx, {
      ownerId: run.owner_id,
      sessionId,
      turnSequence: run.sequence,
    });
    if (trace !== null) return true;
  }
  return false;
}

/**
 * Whether the calls of the attempt the turn ran on went out with its
 * egress trace ID, so a call let out would have marked the turn: the
 * worker's own bind held the ID (`start_bound_at`), and no receipt of an
 * older release says it revoked the ID since. A worker whose bind failed,
 * or an older one that was issued no ID, may have sent calls that marked
 * nothing. Not when the attempt is not found.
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
