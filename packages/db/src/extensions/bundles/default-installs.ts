import { WORKSPACE_MCP_WORKSPACE_REF } from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  agentMcpServerSettings,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";

/**
 * What a new agent starts with, written in the transaction that creates it:
 * every workspace MCP server is on for an agent unless turned off, so a
 * server left out of default installs, one not yet checked, or one whose
 * connection is not active, is turned off for it. Agents that exist are never
 * read here.
 */
export async function installDefaultsForNewAgent(
  tx: Database,
  input: { workspaceId: string; agentId: string },
): Promise<{ mcpServersOff: string[] }> {
  const workspaceId = input.workspaceId.toLowerCase();
  const servers = await tx
    .select({
      id: workspaceMcpServers.id,
      defaultInstall: workspaceMcpServers.defaultInstall,
      authKind: workspaceMcpServers.authKind,
      network: workspaceMcpServers.network,
      state: workspaceMcpConnections.state,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
        eq(workspaceMcpConnections.subject, WORKSPACE_MCP_WORKSPACE_REF),
      ),
    )
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.id));
  const mcpServersOff = servers
    .filter(
      (server) =>
        !server.defaultInstall ||
        server.network === "unchecked" ||
        (server.authKind !== "none" && server.state !== "active"),
    )
    .map((server) => server.id);
  if (mcpServersOff.length > 0) {
    await tx
      .insert(agentMcpServerSettings)
      .values(
        mcpServersOff.map((serverId) => ({
          agentId: input.agentId,
          workspaceId,
          serverId,
          state: "off" as const,
          stateAt: sql`now()`,
        })),
      )
      .onConflictDoNothing();
  }
  return { mcpServersOff };
}
