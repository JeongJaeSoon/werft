import type { UsingAgent } from "@werft-ai/contracts";
import { and, asc, eq, notExists, sql } from "drizzle-orm";
import { agentsByUse, agentsNamedTo, usingAgent } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentMcpServerSettings,
  agents,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { checkedServer } from "./workspace-mcp-records.ts";

/**
 * The agents each server is on for, by its id, that the person may be told
 * of: every agent of the workspace but those it was turned off for.
 */
export async function agentsUsingWorkspaceMcp(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<Map<string, UsingAgent[]>> {
  return agentsByUse(
    await db
      .select({ use: workspaceMcpServers.id, agent: usingAgent })
      .from(workspaceMcpServers)
      .innerJoin(
        agents,
        eq(agents.workspaceId, workspaceMcpServers.workspaceId),
      )
      .where(
        and(
          notDeleted(workspaceMcpServers),
          checkedServer,
          agentsNamedTo(db, workspaceId, userId),
          notExists(
            db
              .select({ one: sql`1` })
              .from(agentMcpServerSettings)
              .where(
                and(
                  eq(agentMcpServerSettings.agentId, agents.id),
                  eq(agentMcpServerSettings.serverId, workspaceMcpServers.id),
                  eq(agentMcpServerSettings.state, "off"),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(agents.name), asc(agents.id)),
  );
}
