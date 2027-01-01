import { and, eq, exists, not, sql } from "drizzle-orm";
import { agentUsable } from "../../access-control/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentMcpServerSettings,
  agents,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";

/** The workspace's servers that some agent `userId` may use has on, by id. */
export async function serversOnForPerson(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<ReadonlySet<string>> {
  const off = db
    .select({ one: sql`1` })
    .from(agentMcpServerSettings)
    .where(
      and(
        eq(agentMcpServerSettings.agentId, agents.id),
        eq(agentMcpServerSettings.serverId, workspaceMcpServers.id),
        eq(agentMcpServerSettings.state, "off"),
      ),
    );
  const agent = db
    .select({ one: sql`1` })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceMcpServers.workspaceId),
        notDeleted(agents),
        agentUsable(db, workspaceId, { userId, keyAgentId: null }, agents.id),
        not(exists(off)),
      ),
    );
  const rows = await db
    .select({ id: workspaceMcpServers.id })
    .from(workspaceMcpServers)
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
        exists(agent),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}
