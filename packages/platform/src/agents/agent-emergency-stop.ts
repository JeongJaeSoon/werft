import type {
  AgentEmergencyStopRequest,
  AgentEmergencyStopResponse,
  ReenableAgentResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  MANAGEMENT_ROLES,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentEmergencyStopStore } from "./ports/agent-emergency-stop-store.ts";

// The one place who may stop the agent is decided: the policy's rule for
// this action, and the same roles read again under the store's locks.
const ACTION = "agent.emergency_stop";
const MANAGERS = MANAGEMENT_ROLES[ACTION] ?? [];

/**
 * Stopping all of an agent's work at once, and turning it on again, by a
 * signed-in person who may: never an API key.
 */
export function createAgentEmergencyStopService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentEmergencyStopStore;
}) {
  const { authorization, store } = deps;

  async function permitted(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, ACTION, {
      kind: "agent",
      id: agentId,
    });
    if (caller.subject.principal?.kind !== "user" || !caller.actor?.userId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "An agent is stopped or turned on again by a signed-in person, not with an API key",
        undefined,
        { reason_code: "person_required" },
      );
    }
  }

  const refused = (outcome: string): never => {
    if (outcome === "actor_inactive") throw ACTOR_INACTIVE();
    if (outcome === "outranked") throw OUTRANKED();
    throw NOT_FOUND();
  };

  return {
    async emergencyStopAgent(
      caller: Caller,
      agentId: string,
      request: AgentEmergencyStopRequest,
    ): Promise<AgentEmergencyStopResponse> {
      await permitted(caller, agentId);
      const result = await store.stop({
        workspaceId: caller.ownerId,
        agentId,
        reason: request.reason,
        principal: caller,
        managerRoles: MANAGERS,
      });
      if (result.outcome === "already_stopped") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The agent is emergency-stopped already",
        );
      }
      if (result.outcome !== "stopped") return refused(result.outcome);
      return {
        agent_id: agentId.toLowerCase(),
        stopped: result.stopped,
        receipt_id: result.receiptId,
      };
    },

    async reenableAgent(
      caller: Caller,
      agentId: string,
      request: AgentEmergencyStopRequest,
    ): Promise<ReenableAgentResponse> {
      await permitted(caller, agentId);
      const result = await store.reenable({
        workspaceId: caller.ownerId,
        agentId,
        reason: request.reason,
        principal: caller,
        managerRoles: MANAGERS,
      });
      if (result.outcome !== "reenabled") return refused(result.outcome);
      return { agent_id: agentId.toLowerCase(), receipt_id: result.receiptId };
    },
  };
}

export type AgentEmergencyStopService = ReturnType<
  typeof createAgentEmergencyStopService
>;
