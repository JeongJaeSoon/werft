import {
  AGENT_IDENTITY_LIST_LIMIT,
  type AgentIdentity,
  type ListAgentIdentitiesResponse,
  type RevokeAgentIdentityResponse,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  AgentIdentityRecord,
  AgentIdentityStore,
} from "./ports/agent-identity-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { ACTOR_INACTIVE, NOT_FOUND, OUTRANKED } from "./service-errors.ts";

// The right installing the agent's app takes: `binding.manage` on the agent,
// which a workspace owner and that agent's managers hold.
const ACTION = "binding.manage";

// What each refusal of the store's revoke becomes.
const REFUSALS = {
  not_found: NOT_FOUND,
  outranked: OUTRANKED,
  actor_inactive: ACTOR_INACTIVE,
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    throw REFUSALS[result.outcome as Refusal]();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

export function agentIdentityView(record: AgentIdentityRecord): AgentIdentity {
  return {
    id: record.id,
    agent_id: record.agentId,
    provider: record.provider,
    app_id: record.appId,
    team_id: record.teamId,
    bot_user_id: record.externalPrincipalId,
    credential_ref: record.credentialRef,
    status: record.status,
    revision: record.revision,
    created_by: record.createdBy,
    created_at: record.createdAt.toISOString(),
    revoked_at: record.revokedAt?.toISOString() ?? null,
  };
}

export function createAgentIdentityService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentIdentityStore;
}) {
  const { authorization, store } = deps;

  const permitted = (caller: Caller, agentId: string) =>
    requirePermitted(authorization, caller, ACTION, {
      kind: "agent",
      id: agentId,
    });

  return {
    async listAgentIdentities(
      caller: Caller,
      agentId: string,
    ): Promise<ListAgentIdentitiesResponse> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const rows = await store.list(
        caller.ownerId,
        agentId,
        AGENT_IDENTITY_LIST_LIMIT,
      );
      return { items: rows.map(agentIdentityView) };
    },

    async revokeAgentIdentity(
      caller: Caller,
      agentId: string,
      identityId: string,
    ): Promise<RevokeAgentIdentityResponse> {
      await permitted(caller, agentId);
      const result = accepted(
        await store.revoke({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          identityId,
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (
        result.outcome !== "revoked" &&
        result.outcome !== "already_revoked"
      ) {
        throw ACTOR_INACTIVE();
      }
      return {
        agent_identity: agentIdentityView(result.identity),
        receipt_id: result.outcome === "revoked" ? result.receiptId : null,
      };
    },
  };
}

export type AgentIdentityService = ReturnType<
  typeof createAgentIdentityService
>;
