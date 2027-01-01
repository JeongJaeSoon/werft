import {
  type Principal,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpHeldToolList,
  type WorkspaceMcpListedTools,
  type WorkspaceMcpNetwork,
  type WorkspaceMcpSubject,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { workspaceMcpConnections, workspaceMcpServers } from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { ownToolListOf } from "./tool-rules.ts";
import { connectionOf } from "./workspace-mcp-records.ts";

// The store's row reads and writes, shared by its methods.

/** A receipt's word on whose connection it was, when not the workspace's. */
export const subjectOfReceipt = (ref: string) =>
  ref === SUBJECT ? {} : { subject: ref };

export async function writeReceipt(
  tx: Database,
  principal: Principal,
  workspaceId: string,
  operation:
    | "create_workspace_mcp_server"
    | "delete_workspace_mcp_server"
    | "set_workspace_mcp_credential"
    | "connect_workspace_mcp_server"
    | "disconnect_workspace_mcp_server"
    | "read_workspace_mcp_tools"
    | "set_workspace_mcp_tools",
  result: Record<string, unknown>,
  on: WorkspaceMcpSubject = WORKSPACE_MCP_WORKSPACE,
): Promise<void> {
  await writeSucceededReceipt(tx, principal, {
    operation,
    // An agent's connection is a change to that agent.
    resource:
      on.kind === "agent"
        ? { kind: "agent", id: on.agentId.toLowerCase() }
        : { kind: "workspace", id: workspaceId },
    workspaceId,
    result,
  });
}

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

/** The workspace's connection row, locked: made with the server. */
export async function heldConnection(tx: Database, serverId: string) {
  const row = await lockedConnection(tx, serverId, SUBJECT);
  if (!row) throw new Error("a workspace MCP server has no connection row");
  return row;
}

/**
 * `subject`'s connection row, locked, for a write that connects with `kind`.
 * Another subject's row than the workspace's is made on its first write, and
 * names its kind; one that is there keeps the kind it has.
 */
export async function connectionFor(
  tx: Database,
  serverId: string,
  subject: string,
  kind: "bearer" | "oauth",
) {
  if (subject === SUBJECT) return heldConnection(tx, serverId);
  await tx
    .insert(workspaceMcpConnections)
    .values({ serverId, subject, authKind: kind })
    .onConflictDoNothing();
  const row = await lockedConnection(tx, serverId, subject);
  if (!row) throw new Error("the connection row just made is gone");
  return row;
}

/**
 * Notes that `subject` now signs in with `kind`: on the server for the
 * workspace, whose row names none, and on the subject's own row otherwise.
 * No one else's sign-in moves the server's kind.
 */
export async function signsInWith(
  tx: Database,
  serverId: string,
  subject: string,
  kind: "bearer" | "oauth",
): Promise<void> {
  if (subject === SUBJECT) {
    await tx
      .update(workspaceMcpServers)
      .set({ authKind: kind })
      .where(eq(workspaceMcpServers.id, serverId));
  } else {
    await tx
      .update(workspaceMcpConnections)
      .set({ authKind: kind })
      .where(connectionOf(serverId, subject));
  }
}

/** The server row's columns for a tool list just read. */
export function listedColumns(listed: WorkspaceMcpListedTools) {
  return {
    tools: listed.tools.map(({ name, description }) => ({ name, description })),
    toolsUnlistable: listed.unlistable,
    toolsSkipped: listed.skipped,
    toolsIncomplete: listed.incomplete,
    toolsReadAt: listed.readAt,
    toolsReadOnly: listed.tools
      .filter((tool) => tool.readOnly)
      .map((tool) => tool.name),
    toolsHintsReadAt: listed.readAt,
  };
}

/** What a receipt says of the address a check judged. */
export const checkOfReceipt = (network: WorkspaceMcpNetwork) => ({
  network,
  // The actor is the person who connected it after it was acknowledged.
  ...(network === "private" ? { acknowledged_private: true } : {}),
});

const DISCONNECTED = {
  state: "none" as const,
  reauthReason: null,
  pendingFlowId: null,
  pendingStateSha256: null,
  pendingStartedByUserId: null,
  pendingExpiresAt: null,
  connectedByUserId: null,
  connectedAt: null,
  accessExpiresAt: null,
  grantedScope: null,
  refreshFailedAt: null,
  // What the server listed to the credential that goes.
  toolList: null,
  seenTools: null,
  account: null,
  defaultFolder: null,
};

const { toolList: _kept, ...replaced } = DISCONNECTED;
/**
 * The columns of a write that puts another credential in: the list read with
 * the one before stays, for the next read to say what changed.
 */
export const reconnected = (
  connection: Parameters<typeof ownToolListOf>[0],
) => {
  const own = ownToolListOf(connection);
  const generation = connection.generation + 1;
  return {
    ...replaced,
    state: "active" as const,
    generation,
    ...(own === null ? {} : { toolList: { ...own, kept: generation } }),
  };
};

/**
 * The connection's columns once it is taken out. An agent's keeps the list it
 * had: who connects it again need not be one who may turn tools on, and with
 * nothing to compare every new one would open. With `shown` its own list
 * goes on showing (`ownToolListOf`), its tools unavailable.
 */
export const takenOut = (
  connection: Pick<
    typeof workspaceMcpConnections.$inferSelect,
    "subject" | "state" | "generation" | "toolList"
  >,
  shown: boolean,
) => {
  const { kept: _before, ...list } = connection.toolList ?? {};
  const generation = connection.generation + 1;
  const shows = shown && ownToolListOf(connection) !== null;
  return {
    ...DISCONNECTED,
    ...(connection.subject.startsWith("agent:") && connection.toolList !== null
      ? {
          toolList: {
            ...(list as WorkspaceMcpHeldToolList),
            ...(shows ? { kept: generation } : {}),
          },
        }
      : {}),
    generation,
  };
};
