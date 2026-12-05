import type {
  AgentMemoryAccessResponse,
  MemoryAccess,
  MemoryCeiling,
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
import { lowestMemoryAccess } from "./document-machine.ts";
import type { MemoryAccessStore } from "./ports/memory-access-store.ts";

/** Whether an agent setting would sit above the workspace's ceiling. */
export const aboveMemoryCeiling = (
  access: MemoryAccess,
  ceiling: MemoryAccess,
): boolean => lowestMemoryAccess(access, ceiling) !== access;

const ABOVE_CEILING = (ceiling: MemoryAccess) =>
  new SessionServiceError(
    "MEMORY_ACCESS_ABOVE_CEILING",
    `The workspace allows its agents' memory no more than ${ceiling}`,
    undefined,
    { ceiling },
  );

/**
 * An agent's memory setting, saved by whoever manages the agent, and the
 * workspace's ceiling over every agent's, saved by its admins. Both are read
 * and saved by a person, never with an API key. Lowering the ceiling leaves
 * each agent's setting as it was: a turn takes the lower of the two, so
 * raising the ceiling again gives the agents their settings back.
 */
export function createMemoryAccessService(deps: {
  authorization: AuthorizationPolicy;
  store: MemoryAccessStore;
}) {
  const { authorization, store } = deps;

  const person = (caller: Caller) => {
    const userId = caller.actor?.userId;
    if (caller.subject.principal?.kind !== "user" || !userId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Memory settings are read and saved by a signed-in person, not with an API key",
        undefined,
        { reason_code: "person_required" },
      );
    }
    return userId;
  };

  async function agentManager(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, "agent.manage", {
      kind: "agent",
      id: agentId,
    });
    return person(caller);
  }

  async function workspaceCaller(
    caller: Caller,
    workspaceId: string,
    action: "workspace.read" | "workspace.manage",
  ) {
    // Another workspace's id is the policy's not_found, so a 404.
    await requirePermitted(authorization, caller, action, {
      kind: "workspace",
      id: workspaceId,
    });
    return person(caller);
  }

  async function agentAccessOf(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentMemoryAccessResponse> {
    const row = await store.agentAccess(workspaceId, agentId);
    if (row === null) throw NOT_FOUND();
    return { memory_access: row.memoryAccess, workspace_ceiling: row.ceiling };
  }

  return {
    async getAgentMemoryAccess(
      caller: Caller,
      agentId: string,
    ): Promise<AgentMemoryAccessResponse> {
      await agentManager(caller, agentId);
      return agentAccessOf(caller.ownerId, agentId);
    },

    async putAgentMemoryAccess(
      caller: Caller,
      agentId: string,
      read: () => Promise<MemoryAccess>,
    ): Promise<AgentMemoryAccessResponse> {
      await agentManager(caller, agentId);
      const access = await read();
      const result = await store.setAgentAccess({
        workspaceId: caller.ownerId,
        agentId,
        access,
        principal: caller,
        managerRoles: MANAGEMENT_ROLES["agent.manage"] ?? [],
      });
      switch (result.outcome) {
        case "saved":
          return agentAccessOf(caller.ownerId, agentId);
        case "above_ceiling":
          throw ABOVE_CEILING(result.ceiling);
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        default:
          throw NOT_FOUND();
      }
    },

    async getMemoryCeiling(
      caller: Caller,
      workspaceId: string,
    ): Promise<MemoryCeiling> {
      await workspaceCaller(caller, workspaceId, "workspace.read");
      return { access_ceiling: await store.ceiling(workspaceId) };
    },

    async putMemoryCeiling(
      caller: Caller,
      workspaceId: string,
      read: () => Promise<MemoryAccess>,
    ): Promise<MemoryCeiling> {
      const actorUserId = await workspaceCaller(
        caller,
        workspaceId,
        "workspace.manage",
      );
      const ceiling = await read();
      const result = await store.setCeiling({
        workspaceId,
        actorUserId,
        principal: caller,
        ceiling,
      });
      if (result.outcome === "actor_inactive") throw ACTOR_INACTIVE();
      return { access_ceiling: await store.ceiling(workspaceId) };
    },
  };
}

export type MemoryAccessService = ReturnType<typeof createMemoryAccessService>;
