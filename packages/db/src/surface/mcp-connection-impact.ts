import type {
  WorkspaceMcpImpact,
  WorkspaceMcpImpactStore,
} from "@werft-ai/platform";
import { and, eq, isNull, ne, notExists, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentMcpServerSettings,
  agents,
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
 * workspace's, and with none where connected tools are off.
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
    .select({ id: workspaceMcpServers.id })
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
      : undefined,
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
  // A routine in a place with no binding, a DM, is the workspace's.
  const itsAccount: SQL =
    subject.kind === "agent"
      ? sql`COALESCE(${onAgentAccount}, false)`
      : sql`(NOT COALESCE(${onAgentAccount}, false)
        AND COALESCE(${connectedToolsServe("surface_bindings")}, true))`;
  const channel = and(
    eq(surfaceBindings.agentId, agents.id),
    ne(surfaceBindings.surfaceKind, "dm"),
    eq(surfaceBindings.mode, "on"),
    isNull(surfaceBindings.revokedAt),
  );
  const count = sql<number>`count(*)::int`;
  const [[agentRows], [channelRows], [routineRows]] = await Promise.all([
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
      .leftJoin(
        surfaceBindings,
        and(
          channel,
          eq(surfaceBindings.installationId, routines.installationId),
          eq(surfaceBindings.externalSurfaceId, routines.channelId),
        ),
      )
      .where(and(using, itsAccount)),
  ]);
  return {
    agents: agentRows?.count ?? 0,
    channels: channelRows?.count ?? 0,
    routines: routineRows?.count ?? 0,
  };
}

export const createPostgresMcpImpactStore = (
  db: Database,
): WorkspaceMcpImpactStore => ({
  impactOf: (workspaceId, serverId, subject) =>
    workspaceMcpImpact(db, workspaceId, serverId, subject),
});
