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

const BAD_TIME_ZONE = () =>
  new SessionServiceError(
    "BAD_REQUEST",
    "time_zone must be an IANA time zone",
    undefined,
    { reason_code: "bad_time_zone" },
  );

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
      const asked = await read();
      const timeZone =
        asked.time_zone === undefined
          ? undefined
          : resolvedTimeZone(asked.time_zone);
      if (timeZone === null) throw BAD_TIME_ZONE();
      const result = await store.set({
        workspaceId: caller.ownerId,
        agentId,
        change: { ...asked, ...(timeZone && { time_zone: timeZone }) },
        principal: caller,
      });
      switch (result.outcome) {
        case "saved":
          return result.digest;
        case "no_time_zone":
          throw BAD_TIME_ZONE();
        case "no_hours":
          throw new SessionServiceError(
            "BAD_REQUEST",
            "ends_at must differ from starts_at",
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

export type AgentRoutineDigestService = ReturnType<
  typeof createAgentRoutineDigestService
>;
