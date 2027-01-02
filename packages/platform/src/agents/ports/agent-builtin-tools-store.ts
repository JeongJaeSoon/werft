import type {
  BuiltinToolPermissions,
  PutBuiltinToolPermissionsRequest,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type PutAgentBuiltinToolsResult =
  /** receiptId is null when the agent already had these. */
  | { outcome: "saved"; receiptId: string | null }
  | { outcome: "not_found" | "actor_inactive" | "outranked" | "stale" };

export interface AgentBuiltinToolsStore {
  /** Null for an agent that is not the workspace's, or is deleted. */
  read(
    workspaceId: string,
    agentId: string,
  ): Promise<BuiltinToolPermissions | null>;
  /**
   * Under the agent row's lock, with the acting person still allowed to
   * manage the agent. `stale` when a group named is another than the request
   * last read. A change writes its `set_agent_builtin_tools` receipt in the
   * same transaction.
   */
  put(input: {
    workspaceId: string;
    agentId: string;
    change: PutBuiltinToolPermissionsRequest;
    principal: Principal;
  }): Promise<PutAgentBuiltinToolsResult>;
}
