import type { AgentWebSearch } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type SetAgentWebSearchResult =
  /** receiptId is null when the value was already the one asked for. */
  | { outcome: "saved"; receiptId: string | null }
  | { outcome: "not_found" | "actor_inactive" };

export interface AgentWebSearchStore {
  /** Null for an agent that is not the workspace's, or is deleted. */
  read(workspaceId: string, agentId: string): Promise<AgentWebSearch | null>;
  /**
   * Under the agent row's lock, with the acting person still an admin of the
   * workspace. A change writes its `set_agent_web_search` receipt in the same
   * transaction.
   */
  setOff(input: {
    workspaceId: string;
    agentId: string;
    actorUserId: string;
    off: boolean;
    principal: Principal;
  }): Promise<SetAgentWebSearchResult>;
}
