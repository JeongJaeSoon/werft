import type { WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

export type SetAgentDmEnabledResult =
  /** receiptId is null when the value was already the one asked for. */
  | { outcome: "saved"; receiptId: string | null }
  | { outcome: "not_found" | "actor_inactive" | "outranked" };

export interface DmSettingsStore {
  /**
   * Under the agent row's lock, with the acting person's right read again.
   * A change writes its `set_agent_dm_enabled` receipt in the same
   * transaction; turning off ends the agent's DM turns not started yet.
   */
  setDmEnabled(input: {
    workspaceId: string;
    agentId: string;
    enabled: boolean;
    principal: Principal;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<SetAgentDmEnabledResult>;
}
