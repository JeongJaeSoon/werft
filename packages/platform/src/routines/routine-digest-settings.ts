import type {
  AgentRoutineDigest,
  AgentRoutineDigestRequest,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentRoutineDigestStore } from "./ports/routine-digest-store.ts";
import { resolvedTimeZone } from "./zoned-time.ts";

/**
 * An agent's overnight digest, read by whoever reads the agent's settings and
 * saved by whoever may change its routines: a signed-in person, never an API
 * key.
 */
export function createAgentRoutineDigestService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentRoutineDigestStore;
}) {
  const { authorization, store } = deps;
  const agent = (id: string) => ({ kind: "agent", id }) as const;
  return {
    async getAgentRoutineDigest(
      caller: Caller,
      agentId: string,
    ): Promise<AgentRoutineDigest> {
      await requirePermitted(
        authorization,
        caller,
        "agent.settings_read",
        agent(agentId),
      );
      const digest = await store.read(caller.ownerId, agentId);
      if (digest === null) throw NOT_FOUND();
      return digest;
    },

    async putAgentRoutineDigest(
      caller: Caller,
      agentId: string,
      read: () => Promise<AgentRoutineDigestRequest>,
    ): Promise<AgentRoutineDigest> {
      await requirePermitted(
        authorization,
        caller,
        "routine.manage",
        agent(agentId),
      );
      if (caller.subject.principal?.kind !== "user" || !caller.actor?.userId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "The overnight digest is set by a signed-in person, not with an API key",
          undefined,
          { reason_code: "person_required" },
        );
      }
      const asked = await read();
      const timeZone = resolvedTimeZone(asked.time_zone);
      if (timeZone === null) {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "time_zone must be an IANA time zone",
          undefined,
          { reason_code: "bad_time_zone" },
        );
      }
      const digest = { ...asked, time_zone: timeZone };
      const { outcome } = await store.set({
        workspaceId: caller.ownerId,
        agentId,
        digest,
        principal: caller,
      });
      switch (outcome) {
        case "saved":
          return digest;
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

export type AgentRoutineDigestService = ReturnType<
  typeof createAgentRoutineDigestService
>;
