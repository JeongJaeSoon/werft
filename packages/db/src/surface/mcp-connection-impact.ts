import {
  type WorkspaceMcpImpact,
  type WorkspaceMcpImpactStore,
  workspaceAccountServes,
} from "@werft-ai/platform";
import { and, eq, isNull, ne, notExists, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentMcpServerSettings,
  agents,
  personRoutines,
  routines,
  surfaceBindings,
  workspaceMcpServers,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { agentAccountOn } from "./channel-agent-account.ts";
import { connectedToolsServe } from "./shared-channel-sql.ts";

/**
 * What calls the server with `subject`'s connection now: the agents it is on
 * for, their channels, and the routines that are on. A channel, and a
 * routine by its channel, goes with the agent's own account where that is
 * connected and switched on there (`chosenMcpConnection`), else with the
 * workspace's, and with none where connected tools are off. The assistant goes
 * with the workspace's only where `workspaceAccountServes` says so.
 */
async function workspaceMcpImpact(
  db: Database,
  workspaceId: string,
  serverId: string,
  subject: Parameters<WorkspaceMcpImpactStore["impactOf"]>[2],
): Promise<WorkspaceMcpImpact | null> {
  const ws = workspaceId.toLowerCase();
  const id = serverId.toLowerCase();
  const [server] = await db
    .select({ authKind: workspaceMcpServers.authKind })
    .from(workspaceMcpServers)
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, ws),
        eq(workspaceMcpServers.id, id),
        notDeleted(workspaceMcpServers),
      ),
    );
  if (server === undefined) return null;

  const using = and(
    eq(agents.workspaceId, ws),
    notDeleted(agents),
    subject.kind === "agent"
      ? eq(agents.id, subject.agentId.toLowerCase())
      : workspaceAccountServes({ assistant: true, authKind: server.authKind })
        ? undefined
        : ne(agents.kind, "assistant"),
    notExists(
      db
        .select({ one: sql`1` })
        .from(agentMcpServerSettings)
        .where(
          and(
            eq(agentMcpServerSettings.agentId, agents.id),
            eq(agentMcpServerSettings.serverId, id),
            eq(agentMcpServerSettings.state, "off"),
          ),
        ),
    ),
  );
  const onAgentAccount = sql<boolean>`(${agentAccountOn()}
    AND ${surfaceBindings.agentAccountGuestPausedAt} IS NULL
    AND EXISTS (SELECT 1 FROM workspace_mcp_connections c
      WHERE c.server_id = ${id} AND c.state <> 'none'
        AND c.subject = 'agent:' || ${agents.id}::text))`;
  const itsAccount: SQL =
    subject.kind === "agent"
      ? onAgentAccount
      : sql`(NOT ${onAgentAccount}
        AND ${connectedToolsServe("surface_bindings")})`;
  const channel = and(
    eq(surfaceBindings.agentId, agents.id),
    ne(surfaceBindings.surfaceKind, "dm"),
    eq(surfaceBindings.mode, "on"),
    isNull(surfaceBindings.revokedAt),
  );
  const count = sql<number>`count(*)::int`;
  const [[agentRows], [channelRows], [routineRows], dmRows] = await Promise.all(
    [
      db.select({ count }).from(agents).where(using),
      db
        .select({ count })
        .from(agents)
        .innerJoin(surfaceBindings, channel)
        .where(and(using, itsAccount)),
      db
        .select({ count })
        .from(agents)
        .innerJoin(
          routines,
          and(eq(routines.agentId, agents.id), eq(routines.state, "on")),
        )
        .innerJoin(
          surfaceBindings,
          and(
            channel,
            eq(surfaceBindings.installationId, routines.installationId),
            eq(surfaceBindings.externalSurfaceId, routines.channelId),
          ),
        )
        .where(and(using, itsAccount)),
      // Those people keep with the assistant in their direct messages.
      subject.kind === "agent"
        ? []
        : db
            .select({ count })
            .from(agents)
            .innerJoin(
              personRoutines,
              and(
                eq(personRoutines.agentId, agents.id),
                eq(personRoutines.state, "on"),
              ),
            )
            .where(
              and(
                using,
                sql`NOT EXISTS (SELECT 1 FROM workspace_mcp_connections c
                WHERE c.server_id = ${id} AND c.state = 'active'
                  AND c.subject = 'user:' || ${personRoutines.userId}::text)`,
              ),
            ),
    ],
  );
  return {
    agents: agentRows?.count ?? 0,
    channels: channelRows?.count ?? 0,
    routines: (routineRows?.count ?? 0) + (dmRows[0]?.count ?? 0),
  };
}

export const createPostgresMcpImpactStore = (
  db: Database,
): WorkspaceMcpImpactStore => ({
  impactOf: (workspaceId, serverId, subject) =>
    workspaceMcpImpact(db, workspaceId, serverId, subject),
});
