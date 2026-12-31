import type { AgentCard, AgentUsageScope } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type TurnOnAssistantResult =
  | { outcome: "turned_on"; agentId: string }
  /** The workspace has its one assistant. */
  | { outcome: "already_on" }
  | { outcome: "team_not_found" }
  /** No longer a member, or no longer one who manages the workspace. */
  | { outcome: "actor_inactive" };

export interface AssistantStore {
  /** The workspace's assistant, and whether `userId` may use it; null for none. */
  find(
    workspaceId: string,
    userId: string,
  ): Promise<{ agentId: string; usable: boolean } | null>;
  /**
   * Makes the workspace's one assistant in one transaction with who uses it,
   * its budget and its `create_agent` receipt. It is named in the primary
   * owner's language.
   */
  turnOn(input: {
    principal: Principal;
    workspaceId: string;
    userId: string;
    usage: { scope: AgentUsageScope; teamIds: readonly string[] };
    monthlyBudgetUsd: number;
    card: AgentCard;
    contentSha256: string;
  }): Promise<TurnOnAssistantResult>;
}
