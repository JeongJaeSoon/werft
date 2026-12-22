import {
  AGENT_PROACTIVE_RUNTIME_MISSING,
  type AgentProactive,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  MANAGEMENT_ROLES,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  AgentProactiveRecord,
  AgentProactiveStore,
} from "./ports/agent-proactive-store.ts";

// The one place that says who may turn an agent's speaking first on or off:
// `binding.manage`, held by workspace admins and the agent's own admins, the
// same right that changes a channel's setting.
const MANAGE = "binding.manage";

/**
 * The workspace roles that hold it, which a store reads again under its lock
 * beside the agent's own admins. Whatever else changes a channel's setting
 * for this right, a button in Slack included, asks the store with these.
 */
export const BINDING_MANAGE_ROLES = MANAGEMENT_ROLES[MANAGE] ?? [];

/**
 * An agent's speaking first, read by whoever reads its settings and changed
 * by whoever manages its Slack channels: a signed-in person, never an API
 * key.
 */
export function createAgentProactiveService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentProactiveStore;
}) {
  const { authorization, store } = deps;

  async function personFor(
    caller: Caller,
    action: "agent.settings_read" | typeof MANAGE,
    agentId: string,
  ) {
    await requirePermitted(authorization, caller, action, {
      kind: "agent",
      id: agentId,
    });
    const person = consoleUserOf(caller);
    if (person === null) {
      throw consoleSessionRequired(
        "Speaking first is read and changed from a signed-in console session, not with an API key",
      );
    }
    return person.id;
  }

  async function viewOf(
    caller: Caller,
    agentId: string,
    record: AgentProactiveRecord,
  ): Promise<AgentProactive> {
    const { state } = record;
    return {
      state: state.state,
      listening_until:
        state.state === "listening" ? state.listeningUntil.toISOString() : null,
      can_manage: await wouldAllow(authorization, caller, MANAGE, {
        kind: "agent",
        id: agentId,
      }),
      switches_mention_path: record.switchesMentionPath,
      unavailable: record.runtimeReported
        ? null
        : AGENT_PROACTIVE_RUNTIME_MISSING,
    };
  }

  return {
    async read(caller: Caller, agentId: string): Promise<AgentProactive> {
      await personFor(caller, "agent.settings_read", agentId);
      const record = await store.read({
        workspaceId: caller.ownerId,
        agentId,
      });
      if (record === null) throw NOT_FOUND();
      return viewOf(caller, agentId, record);
    },

    async set(
      caller: Caller,
      agentId: string,
      enabled: boolean,
    ): Promise<AgentProactive> {
      const userId = await personFor(caller, MANAGE, agentId);
      const result = await store.set({
        workspaceId: caller.ownerId,
        agentId,
        enabled,
        userId,
        principal: caller,
        managerRoles: BINDING_MANAGE_ROLES,
      });
      switch (result.outcome) {
        case "saved":
          return viewOf(caller, agentId, result.record);
        case "runtime_missing":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "No conversation runtime has reported to this install, so no one would answer; start one first",
            undefined,
            { reason_code: AGENT_PROACTIVE_RUNTIME_MISSING },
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

export type AgentProactiveService = ReturnType<
  typeof createAgentProactiveService
>;
