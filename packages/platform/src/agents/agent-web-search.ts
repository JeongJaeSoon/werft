import type { AgentWebSearch } from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentWebSearchStore } from "./ports/agent-web-search-store.ts";

/**
 * One agent's WebSearch: read by whoever reads the agent's settings, turned
 * off or back on by an admin of the workspace alone, signed in.
 */
export function createAgentWebSearchService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentWebSearchStore;
}) {
  const { authorization, store } = deps;
  return {
    async getAgentWebSearch(
      caller: Caller,
      agentId: string,
    ): Promise<AgentWebSearch> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const read = await store.read(caller.ownerId, agentId);
      if (read === null) throw NOT_FOUND();
      return read;
    },

    async putAgentWebSearch(
      caller: Caller,
      agentId: string,
      body: () => Promise<{ web_search_off: boolean }>,
    ): Promise<AgentWebSearch> {
      await requirePermitted(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const userId = caller.actor?.userId;
      if (caller.subject.principal?.kind !== "user" || !userId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Web search is turned on or off by a signed-in admin, not with an API key",
          undefined,
          { reason_code: "person_required" },
        );
      }
      const { web_search_off } = await body();
      const result = await store.setOff({
        workspaceId: caller.ownerId,
        agentId,
        actorUserId: userId,
        off: web_search_off,
        principal: caller,
      });
      if (result.outcome === "actor_inactive") throw ACTOR_INACTIVE();
      if (result.outcome === "not_found") throw NOT_FOUND();
      const read = await store.read(caller.ownerId, agentId);
      if (read === null) throw NOT_FOUND();
      return read;
    },
  };
}

export type AgentWebSearchService = ReturnType<
  typeof createAgentWebSearchService
>;
