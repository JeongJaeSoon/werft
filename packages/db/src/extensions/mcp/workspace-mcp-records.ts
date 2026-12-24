import {
  type SecretPurpose,
  WORKSPACE_MCP_CONNECTION_LAYERS,
} from "@werft-ai/contracts";
import {
  type SecretOwnerRef,
  type SecretSlot,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  secretOwnerRef,
  type WorkspaceMcpServerRecord,
  workspaceMcpAcceptedAuthKinds,
} from "@werft-ai/platform";
import { and, asc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../../queries.ts";
import {
  secretValues,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import {
  agentOnlyToolsOf,
  heldToolListOf,
  toolsReadOnlyOf,
} from "./tool-rules.ts";

// How a workspace MCP server's secrets and connection rows are named for a
// subject, and the server read as its record with one subject's connection.

// Every subject below is named by the caller. None defaults to the
// workspace's: a subject left out must not read the workspace's credential.
export const ownerOf = (serverId: string, subject: string) => ({
  kind: "workspace_mcp" as const,
  id: `${serverId.toLowerCase()}:${subject}`,
});
export const slotOf = (
  workspaceId: string,
  serverId: string,
  purpose: SecretPurpose,
  subject: string,
): SecretSlot => ({ workspaceId, owner: ownerOf(serverId, subject), purpose });
/** The kinds a server row takes connections with. */
export const acceptedOf = (server: typeof workspaceMcpServers.$inferSelect) =>
  workspaceMcpAcceptedAuthKinds(server.authKind, server.acceptedAuthKinds);
/** `layers` once each, in the contract's order. */
export const inLayerOrder = (layers: readonly string[]) =>
  WORKSPACE_MCP_CONNECTION_LAYERS.filter((layer) => layers.includes(layer));
/** Whose connections a server row takes. */
export const layersOf = (server: typeof workspaceMcpServers.$inferSelect) =>
  server.connectionLayers ?? [...WORKSPACE_MCP_CONNECTION_LAYERS];
/** The one connection row a write to `subject`'s connection may touch. */
export const connectionOf = (
  serverId: string | typeof workspaceMcpServers.id,
  subject: string,
) =>
  and(
    eq(workspaceMcpConnections.serverId, serverId),
    eq(workspaceMcpConnections.subject, subject),
  );

/** The server row of the workspace, locked, or null. */
export async function heldServer(
  tx: Database,
  workspaceId: string,
  serverId: string,
) {
  const [row] = await tx
    .select()
    .from(workspaceMcpServers)
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId.toLowerCase()),
        eq(workspaceMcpServers.id, serverId.toLowerCase()),
        notDeleted(workspaceMcpServers),
      ),
    )
    .for("update");
  return row ?? null;
}

/** `subject`'s connection row, locked, or null. */
export async function lockedConnection(
  tx: Database,
  serverId: string,
  subject: string,
) {
  const [row] = await tx
    .select()
    .from(workspaceMcpConnections)
    .where(connectionOf(serverId, subject))
    .for("update");
  return row ?? null;
}

const creator = alias(users, "workspace_mcp_creator");
const connector = alias(users, "workspace_mcp_connector");

export async function readRecords(
  db: Database,
  workspaceId: string,
  serverId: string | null,
  subject: string,
): Promise<WorkspaceMcpServerRecord[]> {
  const ws = workspaceId.toLowerCase();
  const rows = await db
    .select({
      server: workspaceMcpServers,
      connection: workspaceMcpConnections,
      creatorName: creator.displayName,
      connectorName: connector.displayName,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      workspaceMcpConnections,
      connectionOf(workspaceMcpServers.id, subject),
    )
    .leftJoin(creator, eq(creator.id, workspaceMcpServers.createdByUserId))
    .leftJoin(
      connector,
      eq(connector.id, workspaceMcpConnections.connectedByUserId),
    )
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, ws),
        serverId === null
          ? undefined
          : eq(workspaceMcpServers.id, serverId.toLowerCase()),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  if (rows.length === 0) return [];
  const agentTools = await agentOnlyToolsOf(
    db,
    subject === SUBJECT ? rows.map((row) => row.server) : [],
  );
  // The OAuth client is the server's, so its secret is under the workspace.
  const refs = rows.flatMap((row) =>
    [subject, SUBJECT].map(
      (owner) =>
        secretOwnerRef(ownerOf(row.server.id, owner)) as SecretOwnerRef,
    ),
  );
  const secrets = await db
    .select({
      ownerRef: secretValues.ownerRef,
      purpose: secretValues.purpose,
      last4: secretValues.last4,
    })
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, ws),
        inArray(secretValues.ownerRef, refs),
        inArray(secretValues.purpose, [
          "mcp_bearer_token",
          "mcp_client_secret",
        ]),
      ),
    );
  const secretOf = (serverId: string, purpose: SecretPurpose) =>
    secrets.find(
      (secret) =>
        secret.ownerRef ===
          secretOwnerRef(
            ownerOf(
              serverId,
              purpose === "mcp_client_secret" ? SUBJECT : subject,
            ),
          ) && secret.purpose === purpose,
    );
  return rows.map(({ server, connection, creatorName, connectorName }) => ({
    id: server.id,
    workspaceId: server.workspaceId,
    name: server.name,
    url: server.url,
    authKind: server.authKind,
    acceptedAuthKinds: acceptedOf(server),
    connectionLayers: layersOf(server),
    oauth: server.oauth,
    network: server.network ?? null,
    tools: server.tools.map(({ name, description }) => ({ name, description })),
    agentTools: agentTools.get(server.id) ?? [],
    toolsUnlistable: server.toolsUnlistable,
    toolsSkipped: server.toolsSkipped,
    toolsIncomplete: server.toolsIncomplete,
    toolsReadAt: server.toolsReadAt,
    toolDefault: server.toolDefault,
    toolsReadOnly: toolsReadOnlyOf(server),
    toolChoices: server.toolChoices,
    defaultInstall: server.defaultInstall,
    createdBy:
      server.createdByUserId === null || creatorName === null
        ? null
        : { userId: server.createdByUserId, displayName: creatorName },
    createdAt: server.createdAt,
    connection: {
      state: connection?.state ?? "none",
      authKind: connection?.authKind ?? null,
      reauthReason: connection?.reauthReason ?? null,
      generation: connection?.generation ?? 0,
      connectedBy:
        connection?.connectedByUserId == null || connectorName === null
          ? null
          : {
              userId: connection.connectedByUserId,
              displayName: connectorName,
            },
      connectedAt: connection?.connectedAt ?? null,
      accessExpiresAt: connection?.accessExpiresAt ?? null,
      grantedScope: connection?.grantedScope ?? null,
      refreshFailedAt: connection?.refreshFailedAt ?? null,
      toolList: connection == null ? null : heldToolListOf(connection),
    },
    bearerLast4: secretOf(server.id, "mcp_bearer_token")?.last4 ?? null,
    hasClientSecret: secretOf(server.id, "mcp_client_secret") !== undefined,
  }));
}

export async function readRecord(
  db: Database,
  workspaceId: string,
  serverId: string,
  subject: string,
): Promise<WorkspaceMcpServerRecord | null> {
  return (await readRecords(db, workspaceId, serverId, subject))[0] ?? null;
}
