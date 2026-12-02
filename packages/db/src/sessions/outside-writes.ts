import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { receipts, sessions, turns } from "../schema.ts";

/** One call out of the sandbox that could write, recorded before it was let out. */
export type OutsideWrite = {
  receiptId: string;
  /** `github` for the built-in server, else the workspace MCP server's name. */
  server: string;
  tool: string;
};

export type TurnOutsideWrites = {
  /**
   * The calls recorded on the turn: each built-in GitHub tool that writes at
   * once, and each workspace MCP tool call. Refused calls are not here.
   */
  writes: OutsideWrite[];
  /**
   * Calls the turn's attempt was let out with while it ran no turn: which
   * turn, if any, they belong to is not known.
   */
  unattributed: number;
};

/**
 * What a turn may have written outside, read from the `call_mcp` receipts
 * written before each call left; null for a turn that does not exist. What a
 * worker reported is not read here.
 */
export async function turnOutsideWrites(
  executor: Database,
  input: { sessionId: string; turnId: number },
): Promise<TurnOutsideWrites | null> {
  const [turn] = await executor
    .select({
      ownerId: sessions.ownerId,
      attemptId: turns.attemptId,
      createdAt: turns.createdAt,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        eq(turns.sequence, input.turnId),
      ),
    )
    .limit(1);
  if (!turn) return null;
  const turnRef = sql<string | null>`${receipts.targetRef} ->> 'turn_id'`;
  const rows = await executor
    .select({
      id: receipts.id,
      turnId: turnRef,
      server: sql<string>`${receipts.result} ->> 'server_id'`,
      tool: sql<string>`${receipts.result} ->> 'tool'`,
    })
    .from(receipts)
    .where(
      and(
        // receipts_owner_created_at_idx: none is written before its turn.
        eq(receipts.ownerId, turn.ownerId),
        gte(receipts.createdAt, turn.createdAt),
        eq(receipts.operation, "call_mcp"),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef} ->> 'session_id' = ${input.sessionId}`,
        or(
          sql`${turnRef} = ${String(input.turnId)}`,
          turn.attemptId === null
            ? sql`false`
            : and(
                isNull(turnRef),
                sql`${receipts.result} ->> 'attempt_id' = ${turn.attemptId}`,
              ),
        ),
      ),
    )
    .orderBy(asc(receipts.createdAt), asc(receipts.id));
  return {
    writes: rows
      .filter((row) => row.turnId !== null)
      .map((row) => ({
        receiptId: row.id,
        server: row.server,
        tool: row.tool,
      })),
    unattributed: rows.filter((row) => row.turnId === null).length,
  };
}
