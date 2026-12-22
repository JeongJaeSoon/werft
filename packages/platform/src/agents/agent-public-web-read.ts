import type { AgentPublicWebRead } from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentPublicWebReadStore } from "./ports/agent-public-web-read-store.ts";

/**
 * One agent's public web read: read by whoever reads the agent's settings,
 * turned on or off by an admin of the workspace alone, signed in.
 */
export function createAgentPublicWebReadService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentPublicWebReadStore;
}) {
  const { authorization, store } = deps;
  return {
    async getAgentPublicWebRead(
      caller: Caller,
      agentId: string,
    ): Promise<AgentPublicWebRead> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const read = await store.read(caller.ownerId, agentId);
      if (read === null) throw NOT_FOUND();
      return read;
    },

    async putAgentPublicWebRead(
      caller: Caller,
      agentId: string,
      body: () => Promise<{ public_web_read: boolean }>,
    ): Promise<AgentPublicWebRead> {
      await requirePermitted(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const userId = caller.actor?.userId;
      if (caller.subject.principal?.kind !== "user" || !userId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Public web read is turned on or off by a signed-in admin, not with an API key",
          undefined,
          { reason_code: "person_required" },
        );
      }
      const { public_web_read } = await body();
      const result = await store.set({
        workspaceId: caller.ownerId,
        agentId,
        actorUserId: userId,
        enabled: public_web_read,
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

export type AgentPublicWebReadService = ReturnType<
  typeof createAgentPublicWebReadService
>;
