import type { WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { EmergencyStopCounts } from "../../surface/ports/surface-binding-store.ts";

type AgentStopInput = {
  workspaceId: string;
  agentId: string;
  reason: string;
  principal: Principal;
  managerRoles: readonly WorkspaceRole[];
};

type Refused = { outcome: "not_found" | "actor_inactive" | "outranked" };

export type EmergencyStopAgentResult =
  | { outcome: "stopped"; receiptId: string; stopped: EmergencyStopCounts }
  | { outcome: "already_stopped" }
  | Refused;

export type ReenableAgentResult =
  /** receiptId is null when the agent was not stopped: nothing was written. */
  { outcome: "reenabled"; receiptId: string | null } | Refused;

export interface AgentEmergencyStopStore {
  /**
   * In one transaction, with the acting person's right read again: the
   * agent is `paused` with who stopped it, when and why, each of its open
   * sessions is stopped, the approvals and questions they wait on are
   * cancelled for good, its conversation turns end, its unsent posts are
   * cancelled, and an `emergency_stop_agent` receipt is written.
   */
  stop(input: AgentStopInput): Promise<EmergencyStopAgentResult>;
  /**
   * The agent is `active` again and the stop cleared, with a
   * `reenable_agent` receipt naming the stop it ended. Sessions it paused
   * stay paused until a person resumes them.
   */
  reenable(input: AgentStopInput): Promise<ReenableAgentResult>;
}
