import type { AgentPublicWebRead } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type SetAgentPublicWebReadResult =
  /** receiptId is null when the value was already the one asked for. */
  | { outcome: "saved"; receiptId: string | null }
  | { outcome: "not_found" | "actor_inactive" };

export interface AgentPublicWebReadStore {
  /** Null for an agent that is not the workspace's, or is deleted. */
  read(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentPublicWebRead | null>;
  /**
   * Under the agent row's lock, with the acting person still an admin of the
   * workspace. A change writes its `set_agent_public_web_read` receipt in
   * the same transaction.
   */
  set(input: {
    workspaceId: string;
    agentId: string;
    actorUserId: string;
    enabled: boolean;
    principal: Principal;
  }): Promise<SetAgentPublicWebReadResult>;
}
