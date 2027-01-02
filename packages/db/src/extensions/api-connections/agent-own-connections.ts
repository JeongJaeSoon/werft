import {
  type AgentOwnConnections,
  parseAgentId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import { workspaceMcpSubjectRef } from "@werft-ai/platform";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { dropWorkspaceMcpConnectionsOf } from "../mcp/workspace-mcp.ts";
import { deleteApiConnection } from "./api-connections.ts";
import { apiConnectionColumns } from "./live-columns.ts";

// What an agent alone is connected with: its own secrets and the accounts it
// signs in to MCP servers with. The workspace's connections, which every agent
// uses, are never among them.

type OwnConnections = Pick<AgentOwnConnections, "secrets" | "mcp_servers">;
type AgentRef = { workspaceId: string; agentId: string };

/** The agent's own connections by name, without a secret's value. */
export async function agentOwnConnections(
  db: Database,
  agent: AgentRef,
): Promise<OwnConnections> {
  const workspaceId = parseWorkspaceId(agent.workspaceId);
  const agentId = parseAgentId(agent.agentId);
  const subject = workspaceMcpSubjectRef({ kind: "agent", agentId });
  const rows = await db
    .select({ connection: apiConnectionColumns, key: apiConnectionKeys })
    .from(apiConnections)
    .leftJoin(
      apiConnectionKeys,
      and(
        eq(apiConnectionKeys.connectionId, apiConnections.id),
        eq(apiConnectionKeys.subject, subject),
      ),
    )
    .where(
      and(
        eq(apiConnections.workspaceId, workspaceId),
        eq(apiConnections.agentId, agentId),
      ),
    )
    .orderBy(asc(apiConnections.name));
  const ids = rows.map((row) => row.connection.id);
  const hosts = await db
    .select()
    .from(apiConnectionHosts)
    .where(inArray(apiConnectionHosts.connectionId, ids))
    .orderBy(asc(apiConnectionHosts.host), asc(apiConnectionHosts.port));
  const fields = await db
    .select()
    .from(apiConnectionFields)
    .where(inArray(apiConnectionFields.connectionId, ids))
    .orderBy(asc(apiConnectionFields.fieldNo));
  const servers = await db
    .select({
      server_id: workspaceMcpServers.id,
      name: workspaceMcpServers.name,
    })
    .from(workspaceMcpConnections)
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
    )
    .where(
      and(
        eq(workspaceMcpConnections.subject, subject),
        // A row without an account is a sign-in that was never finished.
        ne(workspaceMcpConnections.state, "none"),
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.name), asc(workspaceMcpServers.id));
  return {
    secrets: rows.map(({ connection, key }) => ({
      id: connection.id,
      name: connection.name,
      hosts: hosts
        .filter((host) => host.connectionId === connection.id)
        .map(({ host, port }) => ({ host, port })),
      fields: fields
        .filter((field) => field.connectionId === connection.id)
        .map((field) => ({
          field_no: field.fieldNo,
          env_name: field.envName,
          placement: field.placement,
          param_name: field.paramName,
          fake_prefix: field.fakePrefix,
          fake_length: field.fakeLength,
        })),
      methods: connection.methods,
      path_patterns: connection.pathPatterns,
      follows_allowed: connection.followsAllowed,
      updated_at: (key?.setAt ?? connection.createdAt).toISOString(),
      updated_by: key ? key.setByUserId : connection.createdByUserId,
    })),
    mcp_servers: servers,
  };
}

/**
 * Deletes the agent's own connections but those named, a secret with its
 * addresses and value and an MCP account with its tokens, and answers what
 * went. The caller holds the agent's row, under which one is made.
 */
export async function cutAgentOwnConnections(
  tx: Database,
  agent: AgentRef,
  keep: { secretIds: ReadonlySet<string>; serverIds: ReadonlySet<string> },
): Promise<OwnConnections> {
  const own = await agentOwnConnections(tx, agent);
  const secrets = own.secrets.filter(({ id }) => !keep.secretIds.has(id));
  for (const { id } of secrets) {
    await deleteApiConnection(tx, parseWorkspaceId(agent.workspaceId), id);
  }
  await dropWorkspaceMcpConnectionsOf(
    tx,
    agent.workspaceId,
    { kind: "agent", agentId: parseAgentId(agent.agentId) },
    { except: keep.serverIds, agentStays: true },
  );
  return {
    secrets,
    mcp_servers: own.mcp_servers.filter(
      ({ server_id }) => !keep.serverIds.has(server_id),
    ),
  };
}
