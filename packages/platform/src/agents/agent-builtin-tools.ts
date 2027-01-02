import type {
  AgentBuiltinTools,
  PutBuiltinToolPermissionsRequest,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentBuiltinToolsStore } from "./ports/agent-builtin-tools-store.ts";

/**
 * An agent's values of the engine's own tools: read by whoever reads the
 * agent's settings, saved by who manages it, signed in.
 */
export function createAgentBuiltinToolsService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentBuiltinToolsStore;
}) {
  const { authorization, store } = deps;
  async function current(caller: Caller, agentId: string) {
    const permissions = await store.read(caller.ownerId, agentId);
    if (permissions === null) throw NOT_FOUND();
    return { permissions };
  }
  return {
    async get(caller: Caller, agentId: string): Promise<AgentBuiltinTools> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      return current(caller, agentId);
    },

    async put(
      caller: Caller,
      agentId: string,
      read: () => Promise<PutBuiltinToolPermissionsRequest>,
    ): Promise<AgentBuiltinTools> {
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
      if (consoleUserOf(caller) === null || !caller.actor?.userId) {
        throw consoleSessionRequired(
          "An agent's built-in tools are saved from a signed-in console session, not with an API key",
        );
      }
      const { outcome } = await store.put({
        workspaceId: caller.ownerId,
        agentId,
        change: await read(),
        principal: caller,
      });
      switch (outcome) {
        case "saved":
          return current(caller, agentId);
        case "stale":
          throw new SessionServiceError(
            "VERSION_MISMATCH",
            "Someone else changed these settings since they were read; read them again",
          );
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

export type AgentBuiltinToolsService = ReturnType<
  typeof createAgentBuiltinToolsService
>;
