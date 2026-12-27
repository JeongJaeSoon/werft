import { and, asc, eq, gt, gte, inArray, max, min, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { receipts } from "../schema.ts";

/**
 * The servers the session has called with a person's own account since
 * `since`, by name, the first called first: what a post says it was made with.
 */
export async function ownAccountServersOf(
  db: Database,
  session: { id: string; ownerId: string; since: Date },
): Promise<string[]> {
  const server = sql<string>`${receipts.result} ->> 'server_id'`;
  const rows = await db
    .select({ server })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, session.ownerId),
        gte(receipts.createdAt, session.since),
        eq(receipts.operation, "call_mcp"),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef} ->> 'session_id' = ${session.id}`,
        sql`${receipts.result} ->> 'connection_owner' = 'user'`,
      ),
    )
    .groupBy(server)
    .orderBy(asc(min(receipts.createdAt)));
  return rows.map((row) => row.server);
}

/** How far back an agent's calls still order its servers. */
const LAST_CALL_DAYS = 30;

/**
 * When the agent last called each of these workspace servers, from the
 * egress proxy's accepted `call_mcp` receipts of its workspace in the last
 * LAST_CALL_DAYS days; a refused call is none. A server it did not call then
 * is absent. Read on the receipts' owner and time index, and only when
 * servers do not all fit a session, so no new table or index is kept for it.
 */
export async function lastWorkspaceMcpCalls(
  db: Database,
  input: { workspaceId: string; agentId: string; serverIds: readonly string[] },
): Promise<Map<string, Date>> {
  if (input.serverIds.length === 0) return new Map();
  const serverId = sql<string>`${receipts.result} ->> 'workspace_server_id'`;
  const rows = await db
    .select({ serverId, at: max(receipts.createdAt) })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, input.workspaceId),
        gt(
          receipts.createdAt,
          sql`now() - make_interval(days => ${LAST_CALL_DAYS})`,
        ),
        eq(receipts.operation, "call_mcp"),
        eq(receipts.status, "accepted"),
        sql`${receipts.result} ->> 'agent_id' = ${input.agentId}`,
        inArray(serverId, [...input.serverIds]),
      ),
    )
    .groupBy(serverId);
  return new Map(
    rows.flatMap((row) => (row.at === null ? [] : [[row.serverId, row.at]])),
  );
}
