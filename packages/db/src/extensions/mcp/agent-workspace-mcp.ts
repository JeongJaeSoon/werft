import type { WorkspaceMcpStart } from "@werft-ai/contracts";
import type {
  AgentWorkspaceMcpServerRow,
  AgentWorkspaceMcpStore,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { lockAgentToChange } from "../../agents/agents.ts";
import type { Database } from "../../queries.ts";
import {
  agentReleases,
  agents,
  agentWorkspaceMcpServers,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";

const SUBJECT = "workspace";

/** An agent uses a workspace server unless an agent admin turned it off. */
const usedByAgent = or(
  isNull(agentWorkspaceMcpServers.enabled),
  eq(agentWorkspaceMcpServers.enabled, true),
);

/**
 * The workspace servers the release's agent uses, with their URLs and tools
 * now, for `sessions.workspace_mcp_start`: every server of its workspace but
 * those turned off for it, and, when the caller's limit names the MCP
 * servers it may reach (`allowed`), only those. Called with the agent row
 * held FOR SHARE (a save holds it FOR UPDATE), so the agent's choices cannot
 * move; the server rows are held FOR SHARE so a delete waits for the session
 * row. Null when none is left.
 */
export async function captureWorkspaceMcpStart(
  tx: Database,
  releaseId: string,
  allowed: readonly string[] | null = null,
): Promise<WorkspaceMcpStart | null> {
  const rows = await tx
    .select({
      id: workspaceMcpServers.id,
      name: workspaceMcpServers.name,
      url: workspaceMcpServers.url,
      tools: workspaceMcpServers.tools,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.workspaceId, agents.workspaceId),
    )
    .leftJoin(
      agentWorkspaceMcpServers,
      and(
        eq(agentWorkspaceMcpServers.agentId, agents.id),
        eq(agentWorkspaceMcpServers.serverId, workspaceMcpServers.id),
      ),
    )
    .where(
      and(
        eq(agentReleases.id, releaseId),
        notDeleted(workspaceMcpServers),
        usedByAgent,
      ),
    )
    .orderBy(asc(workspaceMcpServers.name))
    .for("share", { of: workspaceMcpServers });
  const kept =
    allowed === null ? rows : rows.filter((row) => allowed.includes(row.name));
  if (kept.length === 0) return null;
  return {
    servers: kept.map((row) => ({
      id: row.id,
      name: row.name,
      url: row.url,
      tools: row.tools.map((tool) => `mcp__${row.name}__${tool.name}`),
    })),
  };
}

async function listOf(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentWorkspaceMcpServerRow[]> {
  const rows = await db
    .select({
      id: workspaceMcpServers.id,
      name: workspaceMcpServers.name,
      tools: workspaceMcpServers.tools,
      enabled: agentWorkspaceMcpServers.enabled,
      state: workspaceMcpConnections.state,
      connectedByUserId: workspaceMcpConnections.connectedByUserId,
      connectorName: users.displayName,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      agentWorkspaceMcpServers,
      and(
        eq(agentWorkspaceMcpServers.serverId, workspaceMcpServers.id),
        eq(agentWorkspaceMcpServers.agentId, agentId),
      ),
    )
    .leftJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
        eq(workspaceMcpConnections.subject, SUBJECT),
      ),
    )
    .leftJoin(users, eq(users.id, workspaceMcpConnections.connectedByUserId))
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  return rows.map((row) => ({
    serverId: row.id,
    name: row.name,
    on: row.enabled !== false,
    state: row.state ?? "none",
    connectedBy:
      row.connectedByUserId === null ||
      row.connectedByUserId === undefined ||
      row.connectorName === null
        ? null
        : { userId: row.connectedByUserId, displayName: row.connectorName },
    toolCount: row.tools.length,
  }));
}

export function createPostgresAgentWorkspaceMcpStore(
  db: Database,
): AgentWorkspaceMcpStore {
  return {
    async list(workspaceId, agentId) {
      const ws = workspaceId.toLowerCase();
      const id = agentId.toLowerCase();
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.workspaceId, ws), eq(agents.id, id)))
        .limit(1);
      if (agent === undefined) return null;
      return listOf(db, ws, id);
    },

    put(input) {
      return db.transaction(async (tx) => {
        const ws = input.workspaceId.toLowerCase();
        const agentId = input.agentId.toLowerCase();
        // Agent row first, then the servers: the order a session start takes.
        const locked = await lockAgentToChange(tx, input, agentId);
        if ("outcome" in locked) return locked;
        const named =
          input.serverIds.length === 0
            ? []
            : await tx
                .select({
                  id: workspaceMcpServers.id,
                  name: workspaceMcpServers.name,
                })
                .from(workspaceMcpServers)
                .where(
                  and(
                    eq(workspaceMcpServers.workspaceId, ws),
                    inArray(workspaceMcpServers.id, [...input.serverIds]),
                    notDeleted(workspaceMcpServers),
                  ),
                )
                .for("share");
        const nameOf = new Map(named.map((row) => [row.id, row.name]));
        const unknown = input.serverIds.findIndex((id) => !nameOf.has(id));
        if (unknown >= 0) {
          return { outcome: "server_unknown" as const, at: unknown };
        }
        // Every server of the workspace gets the agent's word: the ones not
        // named are off, so a server added later is the only one left on by
        // default.
        const servers = await tx
          .select({
            id: workspaceMcpServers.id,
            name: workspaceMcpServers.name,
            enabled: agentWorkspaceMcpServers.enabled,
          })
          .from(workspaceMcpServers)
          .leftJoin(
            agentWorkspaceMcpServers,
            and(
              eq(agentWorkspaceMcpServers.serverId, workspaceMcpServers.id),
              eq(agentWorkspaceMcpServers.agentId, agentId),
            ),
          )
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, ws),
              notDeleted(workspaceMcpServers),
            ),
          )
          .orderBy(asc(workspaceMcpServers.name));
        const before = servers
          .filter((row) => row.enabled !== false)
          .map(({ id, name }) => ({ id, name }));
        const after = servers
          .filter((row) => nameOf.has(row.id))
          .map(({ id, name }) => ({ id, name }));
        const same =
          before.length === after.length &&
          before.every((row) => nameOf.has(row.id));
        if (same) return { outcome: "saved" as const, receiptId: null };
        await tx
          .insert(agentWorkspaceMcpServers)
          .values(
            servers.map((row) => ({
              agentId,
              workspaceId: ws,
              serverId: row.id,
              addedByUserId: input.userId,
              enabled: nameOf.has(row.id),
            })),
          )
          .onConflictDoUpdate({
            target: [
              agentWorkspaceMcpServers.agentId,
              agentWorkspaceMcpServers.serverId,
            ],
            set: { enabled: sql`excluded.enabled` },
          });
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_workspace_mcp",
          resource: { kind: "agent", id: agentId },
          workspaceId: ws,
          result: { agent_id: agentId, before, after },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
