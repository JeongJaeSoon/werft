import { and, eq } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";

/**
 * What a memory harvest reads of the turn that ends it: how the turn was
 * judged and what it came from, and its session's workspace, agent and
 * variables. Null when the session has no such turn.
 */
export async function memoryTurnOf(
  db: Database,
  sessionId: string,
  sequence: number,
) {
  const [row] = await db
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      memoryAccess: turns.memoryAccess,
      sources: turns.sources,
      envStart: sessions.envStart,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .limit(1);
  return row ?? null;
}
