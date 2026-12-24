import type { AgentChannelSearch } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type SetAgentChannelSearchResult =
  | { outcome: "saved" }
  | { outcome: "not_found" | "actor_inactive" | "workspace_off" };

export interface AgentChannelSearchStore {
  /** Null for an agent that is not the workspace's, or is deleted. */
  read(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentChannelSearch | null>;
  /**
   * Under the agent row's lock, with the acting person still an admin of the
   * workspace. `workspace_off`: turned on while the workspace has it off. A
   * change writes its `set_agent_channel_search` receipt in the same
   * transaction.
   */
  setOff(input: {
    workspaceId: string;
    agentId: string;
    actorUserId: string;
    off: boolean;
    principal: Principal;
  }): Promise<SetAgentChannelSearchResult>;
}
