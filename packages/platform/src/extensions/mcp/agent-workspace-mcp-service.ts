import type {
  AgentId,
  AgentMcpConnection,
  AgentWorkspaceMcpServerList,
  McpServerIcon,
  PutAgentWorkspaceMcpServersRequest,
  PutAgentWorkspaceMcpServersResponse,
  PutAgentWorkspaceMcpToolsRequest,
  PutAgentWorkspaceMcpToolsResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../../access-control/index.ts";
import { LIST_CHANGED, listChangeOf } from "../../list-change.ts";
import {
  type AgentWorkspaceMcpServerRow,
  type AgentWorkspaceMcpStore,
  agentMcpToolsShown,
} from "../ports/agent-workspace-mcp-store.ts";
import type {
  WorkspaceMcpServerRecord,
  WorkspaceMcpStore,
} from "../ports/workspace-mcp-store.ts";
import { SAVED_SINCE } from "./refusals.ts";
import { iconView } from "./server-icon.ts";
import {
  accountView,
  heldToolCount,
  signInReady,
  toolsUnreadView,
} from "./server-view.ts";

const refused = (field: string, reason: string) =>
  new SessionServiceError("BAD_REQUEST", `${field}: ${reason}`, undefined, {
    field,
    reason_code: reason,
  });

// What each refusal an agent's MCP store answers becomes, whichever write
// answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  actor_inactive: ACTOR_INACTIVE,
  outranked: OUTRANKED,
  server_unknown: NOT_FOUND,
  list_changed: LIST_CHANGED,
  tool_unknown: (result: { tool: string }) =>
    refused(`tool_choices.${result.tool}`, "tool_unknown"),
  stale: SAVED_SINCE,
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, (result: never) => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])(result as never);
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

/** Which account it is goes to who manages the agent alone. */
function connectionOf(
  record: WorkspaceMcpServerRecord,
  manages: boolean,
): AgentMcpConnection {
  const { connection } = record;
  // A row left by a disconnect still names the kind it had.
  const authKind = connection.state === "none" ? null : connection.authKind;
  return {
    allowed:
      record.connectionLayers.includes("agent") &&
      record.network !== "unchecked",
    workspace_allowed: record.connectionLayers.includes("workspace"),
    accepted_auth_kinds: record.acceptedAuthKinds,
    auth_kind: authKind,
    bearer_last4: authKind === "bearer" ? record.bearerLast4 : null,
    state: connection.state,
    reauth_reason: connection.reauthReason,
    connected_by:
      connection.connectedBy === null
        ? null
        : {
            user_id: connection.connectedBy.userId,
            display_name: connection.connectedBy.displayName,
          },
    connected_at: connection.connectedAt?.toISOString() ?? null,
    ...(manages ? accountView(connection) : {}),
    sign_in_ready: signInReady(record),
    tool_count: heldToolCount(record),
    ...(manages ? toolsUnreadView(connection) : {}),
  };
}

const listOf = (
  rows: readonly AgentWorkspaceMcpServerRow[],
  connections: readonly WorkspaceMcpServerRecord[],
  manages: boolean,
): AgentWorkspaceMcpServerList => ({
  items: rows.map((row) => ({
    server_id: row.serverId,
    name: row.name,
    on: row.on,
    ...(row.unchecked ? { unchecked: true } : {}),
    state: row.state,
    connected_by:
      row.connectedBy === null
        ? null
        : {
            user_id: row.connectedBy.userId,
            display_name: row.connectedBy.displayName,
          },
    tool_count: row.toolCount,
    tool_default: row.toolDefault === "allow_all" ? "allow_all" : "read_only",
    tools: row.tools.map((tool) => ({
      name: tool.name,
      read_only: tool.readOnly,
      workspace_allowed: tool.workspaceValue !== "block",
      agent_blocked: tool.agentValue === "block",
      ...(tool.available ? {} : { unavailable: true as const }),
      ...(tool.off === undefined ? {} : { off: tool.off }),
      ...(tool.agentAccountOnly ? { agent_account_only: true as const } : {}),
    })),
    ...(row.sessionLeftOut === undefined
      ? {}
      : { session_left_out: row.sessionLeftOut }),
    ...connectionFor(row.serverId, connections, manages),
  })),
});

function connectionFor(
  serverId: string,
  connections: readonly WorkspaceMcpServerRecord[],
  manages: boolean,
): { icon?: McpServerIcon; agent_connection?: AgentMcpConnection } {
  const record = connections.find((server) => server.id === serverId);
  return record === undefined
    ? {}
    : { ...iconView(record), agent_connection: connectionOf(record, manages) };
}

/**
 * Which of the workspace's MCP servers an agent's sessions may call: all of
 * them unless an agent manager turned one off. Saved apart from the card, so it
 * makes no release; turning one off reaches running sessions, turning one on
 * (or adding a server) only the next session. Whoever manages
 * the agent reads it; it is saved from a signed-in console session.
 */
export function createAgentWorkspaceMcpService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentWorkspaceMcpStore;
  /** The workspace's servers, each with the agent's own connection. */
  connections: Pick<WorkspaceMcpStore, "list">;
}) {
  const { authorization, store, connections } = deps;
  const target = (agentId: string) => ({ kind: "agent", id: agentId }) as const;

  /** `manages` is asked only for what whoever does not manage the agent may not see. */
  async function listed(
    workspaceId: string,
    agentId: string,
    manages: () => Promise<boolean> = async () => true,
  ) {
    const all = await store.list(workspaceId, agentId);
    if (all === null) throw NOT_FOUND();
    const subject = {
      kind: "agent",
      agentId: agentId.toLowerCase() as AgentId,
    } as const;
    const records = await connections.list(workspaceId, subject);
    const seesAll =
      (!all.some((row) => row.tools.some((tool) => tool.agentAccountOnly)) &&
        records.every(
          ({ connection }) =>
            connection.account === null && connection.toolsUnread === null,
        )) ||
      (await manages());
    const rows = all.map((row) => ({
      ...row,
      tools: agentMcpToolsShown(row.tools, seesAll),
    }));
    return listOf(rows, records, seesAll);
  }

  async function agentManager(caller: Caller, agentId: string) {
    await requirePermitted(
      authorization,
      caller,
      "agent.manage",
      target(agentId),
    );
    const userId = caller.actor?.userId;
    if (consoleUserOf(caller) === null || !userId) {
      throw consoleSessionRequired(
        "An agent's workspace MCP servers are saved from a signed-in console session, not with an API key",
      );
    }
    return userId;
  }

  return {
    async list(
      caller: Caller,
      agentId: string,
    ): Promise<AgentWorkspaceMcpServerList> {
      await requirePermitted(
        authorization,
        caller,
        "agent.settings_read",
        target(agentId),
      );
      return listed(caller.ownerId, agentId, () =>
        wouldAllow(authorization, caller, "agent.manage", target(agentId)),
      );
    },

    async put(
      caller: Caller,
      agentId: string,
      request: PutAgentWorkspaceMcpServersRequest,
    ): Promise<PutAgentWorkspaceMcpServersResponse> {
      const userId = await agentManager(caller, agentId);
      const idsIn = (field: keyof PutAgentWorkspaceMcpServersRequest) => {
        const ids = request[field]?.map((id) => id.toLowerCase());
        const repeated =
          ids?.findIndex((id, at) => ids.indexOf(id) !== at) ?? -1;
        if (repeated >= 0) throw refused(`${field}.${repeated}`, "duplicate");
        return ids;
      };
      const whole = idsIn("server_ids");
      const workspaceId = caller.ownerId;
      const result = accepted(
        await store.put({
          workspaceId,
          agentId,
          change: listChangeOf(
            whole,
            idsIn("add_server_ids"),
            idsIn("remove_server_ids"),
          ),
          seenServerIds: idsIn("seen_server_ids"),
          userId,
          principal: caller,
        }),
        {
          server_unknown: ({ at }: { at: number }) =>
            refused(
              `${whole === undefined ? "add_server_ids" : "server_ids"}.${at}`,
              "server_unknown",
            ),
        },
      );
      if (result.outcome !== "saved") throw NOT_FOUND();
      return {
        servers: await listed(workspaceId, agentId),
        receipt_id: result.receiptId,
      };
    },

    /**
     * Blocks tools of one workspace server for the agent. It narrows the
     * workspace's rules only: a tool named `allow` is refused, never
     * stored, so no agent manager opens what a workspace owner closed.
     */
    async putTools(
      caller: Caller,
      agentId: string,
      serverId: string,
      request: PutAgentWorkspaceMcpToolsRequest,
    ): Promise<PutAgentWorkspaceMcpToolsResponse> {
      const userId = await agentManager(caller, agentId);
      const names = Object.keys(request.tool_choices).sort();
      const widened = names.find(
        (name) => request.tool_choices[name] !== "block",
      );
      if (widened !== undefined) {
        throw refused(`tool_choices.${widened}`, "agent_cannot_allow");
      }
      const workspaceId = caller.ownerId;
      const result = accepted(
        await store.putTools({
          workspaceId,
          agentId,
          serverId: serverId.toLowerCase(),
          blocked: names,
          expectedBlocked: Object.keys(request.expected_tool_choices),
          userId,
          principal: caller,
        }),
      );
      if (result.outcome !== "saved") throw NOT_FOUND();
      return {
        servers: await listed(workspaceId, agentId),
        receipt_id: result.receiptId,
      };
    },
  };
}

export type AgentWorkspaceMcpService = ReturnType<
  typeof createAgentWorkspaceMcpService
>;
