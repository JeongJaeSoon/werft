import {
  AGENT_IDENTITY_LIST_LIMIT,
  AGENT_IDENTITY_MESSAGES,
  type AgentIdentity,
  type LinkAgentIdentityRequest,
  type LinkAgentIdentityResponse,
  type ListAgentIdentitiesResponse,
  type RevokeAgentIdentityResponse,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  MANAGEMENT_ROLES,
} from "./policy.ts";
import type {
  AgentIdentityRecord,
  AgentIdentityStore,
  SlackEventAgent,
  SlackEventKey,
} from "./ports/agent-identity-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import {
  ACTOR_INACTIVE,
  NOT_FOUND,
  OUTRANKED,
  SessionServiceError,
} from "./service-errors.ts";

// Linking an agent to its Slack app is part of installing that app for the
// agent: `binding.manage` on the agent, which a workspace admin and that agent's
// admins hold.
const ACTION = "binding.manage";
const MANAGERS: readonly WorkspaceRole[] = MANAGEMENT_ROLES[ACTION] ?? [];

// What each refusal an agent identity store answers becomes, whichever write
// answered it.
const REFUSALS = {
  agent_not_found: NOT_FOUND,
  not_found: NOT_FOUND,
  not_installed: () =>
    new SessionServiceError(
      "SLACK_NOT_INSTALLED",
      AGENT_IDENTITY_MESSAGES.notInstalled,
    ),
  taken: () =>
    new SessionServiceError(
      "AGENT_IDENTITY_TAKEN",
      AGENT_IDENTITY_MESSAGES.taken,
    ),
  exists: () =>
    new SessionServiceError("ALREADY_EXISTS", AGENT_IDENTITY_MESSAGES.exists),
  credential_ref_in_use: () =>
    new SessionServiceError(
      "CREDENTIAL_REF_IN_USE",
      AGENT_IDENTITY_MESSAGES.refInUse,
    ),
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
    async linkAgentIdentity(
      caller: Caller,
      agentId: string,
      request: LinkAgentIdentityRequest,
    ): Promise<LinkAgentIdentityResponse> {
      await permitted(caller, agentId);
      const result = accepted(
        await store.link({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          key: { appId: request.app_id, teamId: request.team_id },
          credentialRef: request.credential_ref,
          managerRoles: MANAGERS,
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "linked") throw ACTOR_INACTIVE();
      return {
        agent_identity: agentIdentityView(result.identity),
        receipt_id: result.receiptId,
      };
    },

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
          managerRoles: MANAGERS,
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

/**
 * The agent a Slack event moves, for the Slack channel to call on every event
 * it processes: read now, never cached. `agentId` is the agent the event's
 * request URL names, when it names one; an event for another agent than the
 * app's is dropped.
 */
export async function agentForSlackEvent(
  store: Pick<AgentIdentityStore, "resolveSlackEvent">,
  event: SlackEventKey & { agentId?: string },
): Promise<SlackEventAgent> {
  const resolved = await store.resolveSlackEvent({
    appId: event.appId,
    teamId: event.teamId,
  });
  if (
    resolved.status === "resolved" &&
    event.agentId !== undefined &&
    event.agentId.toLowerCase() !== resolved.agentId
  ) {
    return { status: "dropped", reason: "agent_mismatch" };
  }
  return resolved;
}
