import {
  type AdminSubjectInactiveReason,
  type AgentAdminChangeResponse,
  type AgentAdminKind,
  type AgentAdminsView,
  type AssignOwnerlessAgentAdminResponse,
  type ListAdministeredAgentsResponse,
  type ListOwnerlessAgentsResponse,
  OWNERLESS_AGENTS_LIMIT,
  type SetAgentManagingTeamResponse,
  TEAM_LIST_LIMIT,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  MANAGEMENT_ROLES,
} from "./policy.ts";
import type {
  AgentAdminStore,
  AgentAdmins,
} from "./ports/agent-admin-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import {
  ADMIN_SUBJECT_INACTIVE,
  AGENT_NOT_OWNERLESS,
  LAST_AGENT_ADMIN,
  MANAGING_TEAM_EMPTIED,
  NOT_FOUND,
  SessionServiceError,
  TEAM_HOLDING,
  TEAM_NOT_ALLOWED,
  TEAM_NOT_FOUND,
} from "./service-errors.ts";

// What each refusal an agent admin store answers becomes, whichever write
// answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  subject_not_found: NOT_FOUND,
  // The caller's role fell between the decision and the write.
  actor_inactive: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "The caller no longer holds agent.admin.manage",
      undefined,
      { reason_code: "role" },
    ),
  team_not_found: TEAM_NOT_FOUND,
  team_not_allowed: TEAM_NOT_ALLOWED,
  team_holding: TEAM_HOLDING,
  team_empty: (result: { agentIds: readonly string[] }) =>
    MANAGING_TEAM_EMPTIED(result.agentIds),
  last_admin: LAST_AGENT_ADMIN,
  subject_inactive: (result: { reason: AdminSubjectInactiveReason }) =>
    ADMIN_SUBJECT_INACTIVE(result.reason),
  not_ownerless: AGENT_NOT_OWNERLESS,
  subject_changing: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "The team's members kept changing while it was being named; try again",
    ),
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])(result as never);
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

// Who administers an agent: people and teams, named by a workspace admin or
// one of the agent's admins (`agent.admin.manage`).

function adminsView(admins: AgentAdmins): AgentAdminsView {
  return {
    users: admins.users.map((user) => ({
      user_id: user.userId,
      email: user.email,
      display_name: user.displayName,
      created_by: user.createdBy,
      created_at: user.createdAt.toISOString(),
    })),
    teams: admins.teams.map((team) => ({
      team_id: team.teamId,
      name: team.name,
      created_by: team.createdBy,
      created_at: team.createdAt.toISOString(),
    })),
  };
}

export function personOf(caller: Caller): {
  userId: string;
  workspaceId: string;
} {
  const userId = caller.actor?.userId;
  const workspaceId = caller.actor?.workspaceId;
  if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Only a signed-in person administers an agent",
      undefined,
      { reason_code: "role" },
    );
  }
  return { userId, workspaceId };
}

export function createAgentAdminService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentAdminStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const managerRoles = MANAGEMENT_ROLES["agent.admin.manage"] ?? [];
  const teamManagerRoles = MANAGEMENT_ROLES["team.manage"] ?? [];
  const ownerlessRoles = MANAGEMENT_ROLES["agent.ownerless.manage"] ?? [];

  const onOwnerless = (caller: Caller) =>
    requirePermitted(authorization, caller, "agent.ownerless.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });

  const onAgent = (caller: Caller, agentId: string) =>
    requirePermitted(authorization, caller, "agent.admin.manage", {
      kind: "agent",
      id: agentId,
    });

  async function change(
    caller: Caller,
    agentId: string,
    kind: AgentAdminKind,
    subjectId: string,
    add: boolean,
  ): Promise<AgentAdminChangeResponse> {
    await onAgent(caller, agentId);
    // An admin team makes every member of it an admin, so lending one needs
    // the people who manage teams, not just this agent's admin. Removing a
    // team, and either direction for people, stays with agent.admin.manage.
    const lendsTeam = add && kind === "teams";
    if (lendsTeam) {
      await requirePermitted(authorization, caller, "team.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
    }
    const { userId, workspaceId } = personOf(caller);
    const receiptId = newId();
    const input = {
      actor: { principal: caller, workspaceId, userId },
      receiptId,
      agentId,
      subject: { kind: kind === "users" ? "user" : "team", id: subjectId },
      // The store re-reads the actor's role in its transaction against these.
      managerRoles: lendsTeam ? teamManagerRoles : managerRoles,
    } as const;
    const result = accepted(
      add ? await store.add(input) : await store.remove(input),
      {
        subject_not_found: () =>
          new SessionServiceError(
            "NOT_FOUND",
            kind === "users"
              ? "No active member of this workspace has that user id"
              : "No team in this workspace has that id",
          ),
      },
    );
    return {
      admins: adminsView(result.admins),
      receipt_id: result.outcome === "unchanged" ? null : receiptId,
    };
  }

  return {
    async listAgentAdmins(
      caller: Caller,
      agentId: string,
    ): Promise<AgentAdminsView> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const admins = await store.list(caller.ownerId, agentId);
      if (!admins) throw NOT_FOUND();
      return adminsView(admins);
    },

    /**
     * Replaces the agent's managing team. Admins name any live
     * team; anyone else who administers the agent only a team they are in.
     */
    async setManagingTeam(
      caller: Caller,
      agentId: string,
      teamId: string,
    ): Promise<SetAgentManagingTeamResponse> {
      await onAgent(caller, agentId);
      const { userId, workspaceId } = personOf(caller);
      const receiptId = newId();
      const result = accepted(
        await store.setManagingTeam({
          actor: { principal: caller, workspaceId, userId },
          receiptId,
          agentId,
          teamId,
          managerRoles,
        }),
      );
      return {
        agent: result.agent,
        receipt_id: result.outcome === "unchanged" ? null : receiptId,
      };
    },

    /**
     * The agents no one administers, read now: an owner's or admin's list
     * to name someone from. Never an API key.
     */
    async listOwnerlessAgents(
      caller: Caller,
    ): Promise<ListOwnerlessAgentsResponse> {
      await onOwnerless(caller);
      const { workspaceId } = personOf(caller);
      return store.listOwnerless(workspaceId, OWNERLESS_AGENTS_LIMIT);
    },

    /**
     * Names a person or a team admin of an agent no one administers. Refused
     * for a disabled person, a deleted team, or a team the naming found no
     * active member in (one who joins meanwhile may be missed).
     */
    async assignOwnerlessAgentAdmin(
      caller: Caller,
      agentId: string,
      kind: AgentAdminKind,
      subjectId: string,
    ): Promise<AssignOwnerlessAgentAdminResponse> {
      await onOwnerless(caller);
      const { userId, workspaceId } = personOf(caller);
      const receiptId = newId();
      const result = accepted(
        await store.assignOwnerless({
          actor: { principal: caller, workspaceId, userId },
          receiptId,
          agentId,
          subject: { kind: kind === "users" ? "user" : "team", id: subjectId },
          managerRoles: ownerlessRoles,
        }),
        {
          subject_not_found: () =>
            new SessionServiceError(
              "NOT_FOUND",
              kind === "users"
                ? "No member of this workspace has that user id"
                : "No team in this workspace has that id",
            ),
          actor_inactive: () =>
            new SessionServiceError(
              "FORBIDDEN",
              "The caller no longer holds agent.ownerless.manage",
              undefined,
              { reason_code: "role" },
            ),
        },
      );
      return {
        agent: result.agent,
        admins: adminsView(result.admins),
        receipt_id: receiptId,
      };
    },

    addAgentAdmin: (
      caller: Caller,
      agentId: string,
      kind: AgentAdminKind,
      subjectId: string,
    ) => change(caller, agentId, kind, subjectId, true),
    removeAgentAdmin: (
      caller: Caller,
      agentId: string,
      kind: AgentAdminKind,
      subjectId: string,
    ) => change(caller, agentId, kind, subjectId, false),

    /**
     * What the caller administers now. Each row is the store's own
     * administers judgement, read at this request, so it lists nothing a
     * decision on that agent would refuse.
     */
    async listAdministeredAgents(
      caller: Caller,
    ): Promise<ListAdministeredAgentsResponse> {
      const { userId, workspaceId } = personOf(caller);
      return {
        items: await store.listAdministered(
          workspaceId,
          userId,
          TEAM_LIST_LIMIT,
        ),
      };
    },
  };
}

export type AgentAdminService = ReturnType<typeof createAgentAdminService>;
