import type { AgentDmSettings } from "@werft-ai/contracts";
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
import type { DmSettingsStore } from "./ports/dm-settings-store.ts";

/**
 * An agent's one-to-one conversations, turned on or off by whoever manages
 * the agent: a signed-in person, never an API key.
 */
export function createDmSettingsService(deps: {
  authorization: AuthorizationPolicy;
  store: DmSettingsStore;
}) {
  const { authorization, store } = deps;
  return {
    async putAgentDmSettings(
      caller: Caller,
      agentId: string,
      read: () => Promise<AgentDmSettings>,
    ): Promise<AgentDmSettings> {
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
      if (caller.subject.principal?.kind !== "user" || !caller.actor?.userId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "One-to-one conversations are turned on or off by a signed-in person, not with an API key",
          undefined,
          { reason_code: "person_required" },
        );
      }
      const { dm_enabled } = await read();
      const result = await store.setDmEnabled({
        workspaceId: caller.ownerId,
        agentId,
        enabled: dm_enabled,
        principal: caller,
        managerRoles: MANAGEMENT_ROLES["agent.manage"] ?? [],
      });
      switch (result.outcome) {
        case "saved":
          return { dm_enabled };
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        default:
          throw NOT_FOUND();
      }
    },
  };
}

export type DmSettingsService = ReturnType<typeof createDmSettingsService>;
