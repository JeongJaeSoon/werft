import type { AgentChannelSearch } from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentChannelSearchStore } from "./ports/agent-channel-search-store.ts";

/**
 * One agent's search of its chat's public channels: read by whoever reads the
 * agent's settings, turned off or back on by an admin of the workspace alone,
 * signed in.
 */
export function createAgentChannelSearchService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentChannelSearchStore;
}) {
  const { authorization, store } = deps;
  const found = async (workspaceId: string, agentId: string) => {
    const read = await store.read(workspaceId, agentId);
    if (read === null) throw NOT_FOUND();
    return read;
  };
  return {
    async getAgentChannelSearch(
      caller: Caller,
      agentId: string,
    ): Promise<AgentChannelSearch> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      return found(caller.ownerId, agentId);
    },

    async putAgentChannelSearch(
      caller: Caller,
      agentId: string,
      body: () => Promise<{ channel_search_off: boolean }>,
    ): Promise<AgentChannelSearch> {
      await requirePermitted(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const userId = caller.actor?.userId;
      if (caller.subject.principal?.kind !== "user" || !userId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Channel search is turned on or off by a signed-in admin, not with an API key",
          undefined,
          { reason_code: "person_required" },
        );
      }
      const { channel_search_off } = await body();
      const { outcome } = await store.setOff({
        workspaceId: caller.ownerId,
        agentId,
        actorUserId: userId,
        off: channel_search_off,
        principal: caller,
      });
      if (outcome === "actor_inactive") throw ACTOR_INACTIVE();
      if (outcome === "not_found") throw NOT_FOUND();
      if (outcome === "workspace_off") {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "The workspace has channel search off, so it cannot be turned on for one agent",
          undefined,
          { reason_code: "workspace_channel_search_off" },
        );
      }
      return found(caller.ownerId, agentId);
    },
  };
}

export type AgentChannelSearchService = ReturnType<
  typeof createAgentChannelSearchService
>;
