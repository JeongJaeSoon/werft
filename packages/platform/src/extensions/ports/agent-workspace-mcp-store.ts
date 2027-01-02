import type {
  McpToolOffReason,
  ToolPermission,
  WorkspaceMcpLeftOutReason,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { ListChange } from "../../list-change.ts";
import type { ToolPermissionsChange } from "./workspace-mcp-store.ts";

/** A workspace server as an agent's tab lists it. */
export type AgentWorkspaceMcpServerRow = {
  serverId: string;
  name: string;
  on: boolean;
  /** Imported and not yet connected: no session gets it, whatever `on` says. */
  unchecked?: boolean;
  /** Nobody can sign in to it until an owner finishes setting it up. */
  unprepared?: boolean;
  state: "none" | "active" | "needs_reauth";
  connectedBy: { userId: string; displayName: string } | null;
  /** The agent has an account of its own there, whatever state it is in. */
  agentAccount?: true;
  toolCount: number;
  tools: {
    name: string;
    description: string | null;
    readOnly: boolean;
    permission: ToolPermission;
    /** As the workspace's rules alone have it. */
    workspacePermission: ToolPermission;
    /** Blocked for the agent itself, whatever the workspace's rules. */
    blockedForAgent: boolean;
    /** Listed to the agent's own account and not to the workspace's. */
    agentAccountOnly: boolean;
    /** The account the agent's calls use now is listed it. */
    available: boolean;
    /** Off since the server's list changed, until an owner turns it on. */
    off?: McpToolOffReason;
  }[];
  /** Why a session started now would not get it, which is on; absent if it would. */
  sessionLeftOut?: WorkspaceMcpLeftOutReason | undefined;
};

/**
 * The tools someone may be told of, wherever they are told: one only the
 * agent's own account is listed is for whoever manages the agent.
 */
export const agentMcpToolsShown = <Tool extends { agentAccountOnly: boolean }>(
  tools: readonly Tool[],
  manages: boolean,
): Tool[] => tools.filter((tool) => manages || !tool.agentAccountOnly);

export type PutAgentWorkspaceMcpToolsResult =
  | { outcome: "saved"; receiptId: string | null }
  /** `too_loose`: looser than the workspace's own for the tool. */
  | { outcome: "tool_unknown" | "too_loose"; tool: string }
  | {
      outcome:
        | "not_found"
        | "server_unknown"
        | "actor_inactive"
        | "outranked"
        | "stale";
    };

export type PutAgentWorkspaceMcpServersResult =
  | { outcome: "saved"; receiptId: string | null }
  | {
      outcome: "server_unknown";
      /** Index into the servers the change names to be on. */
      at: number;
    }
  | { outcome: "not_found" | "actor_inactive" | "outranked" | "list_changed" };

export interface AgentWorkspaceMcpStore {
  /** Every server of the workspace, by name; null when it has no such agent. */
  list(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentWorkspaceMcpServerRow[] | null>;
  /**
   * Changes the servers on for the agent in one transaction: the agent row
   * is locked first (as a session start does), then the workspace's servers,
   * so one named to be on and deleted meanwhile is `server_unknown` rather
   * than a dangling row.
   */
  put(input: {
    workspaceId: string;
    agentId: string;
    change: ListChange;
    /** The servers a whole list was made of: one outside both is not compared. */
    seenServerIds?: readonly string[] | undefined;
    userId: string;
    principal: Principal;
  }): Promise<PutAgentWorkspaceMcpServersResult>;
  /**
   * Keeps the agent's own word of each named tool of one server, under the
   * agent row's lock as `put` takes it; `allow` keeps none. Every name must be
   * in the server's list last read for the workspace's account or the agent's
   * own. Refused as `toolPermissionsRefusal` says.
   */
  putTools(
    input: ToolPermissionsChange & {
      workspaceId: string;
      agentId: string;
      serverId: string;
      userId: string;
      principal: Principal;
    },
  ): Promise<PutAgentWorkspaceMcpToolsResult>;
}
