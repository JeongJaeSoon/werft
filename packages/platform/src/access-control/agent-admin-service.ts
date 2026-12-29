import {
  type AdminSubjectInactiveReason,
  AGENTS_WITHOUT_MANAGER_LIMIT,
  type AgentAdditionalTeamsChangeResponse,
  type AgentAdditionalTeamsView,
  type AgentManagersChangeResponse,
  type AgentManagersView,
  type AssignAgentManagerResponse,
  type ListAgentsWithoutManagerResponse,
  type ListAssignedAgentsResponse,
  type ListMemberCandidatesQuery,
  TEAM_LIST_LIMIT,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  AgentAdminStore,
  AgentAdminSubject,
  AgentAdmins,
} from "./ports/agent-admin-store.ts";
import {
  actionsOf,
  requirePermitted,
  wouldAllow,
} from "./require-permitted.ts";
import {
  AGENT_HAS_MANAGER,
  LAST_AGENT_MANAGER,
  MANAGER_SUBJECT_INACTIVE,
  NOT_FOUND,
  SessionServiceError,
  TEAM_HOLDING,
  TEAM_NOT_ALLOWED,
  TEAM_NOT_FOUND,
  TEAM_WITHOUT_MANAGER,
} from "./service-errors.ts";
import { candidatesView } from "./team-service.ts";

// What each refusal a store of an agent's managers or managing team answers
// becomes, whichever write answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  subject_not_found: NOT_FOUND,
  // The caller's role fell between the decision and the write.
  actor_inactive: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "The caller no longer holds agent.managers.manage",
      undefined,
      { reason_code: "role" },
    ),
  team_not_found: TEAM_NOT_FOUND,
  team_not_allowed: TEAM_NOT_ALLOWED,
  team_holding: TEAM_HOLDING,
  team_empty: (result: { agentIds: readonly string[] }) =>
    TEAM_WITHOUT_MANAGER(result.agentIds),
  last_manager: LAST_AGENT_MANAGER,
  subject_inactive: (result: { reason: AdminSubjectInactiveReason }) =>
    MANAGER_SUBJECT_INACTIVE(result.reason),
  not_ownerless: AGENT_HAS_MANAGER,
  subject_changing: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "The people in the team kept changing while it was being named; try again",
    ),
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
export function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])(result as never);
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

// Who manages an agent: people named to it, and the team managers of the teams
// it has. An owner or one of the agent's managers names them
// (`agent.managers.manage`).

function managersView(admins: AgentAdmins, emails: boolean): AgentManagersView {
  return {
    managers: admins.users.map((user) => ({
      user_id: user.userId,
      ...(emails && { email: user.email }),
      display_name: user.displayName,
      created_by: user.createdBy,
      created_at: user.createdAt.toISOString(),
    })),
  };
}

function additionalTeamsView(admins: AgentAdmins): AgentAdditionalTeamsView {
  return {
    managing_team: {
      team_id: admins.managingTeam.teamId,
      name: admins.managingTeam.name,
      manager_names: admins.managingTeam.managerNames,
    },
    additional_teams: admins.teams.map((team) => ({
      team_id: team.teamId,
      name: team.name,
      manager_names: team.managerNames,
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
      "Only a signed-in person manages an agent",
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

  const onOwnerless = (caller: Caller) =>
    requirePermitted(authorization, caller, "agent.without_manager.assign", {
      kind: "workspace",
      id: caller.ownerId,
    });

  // Emails are for those who read the member list.
  const readsEmails = (caller: Caller) =>
    wouldAllow(authorization, caller, "member.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });

  const onAgent = (caller: Caller, agentId: string) =>
    requirePermitted(authorization, caller, "agent.managers.manage", {
      kind: "agent",
      id: agentId,
    });

  async function change(
    caller: Caller,
    agentId: string,
    subject: AgentAdminSubject,
    add: boolean,
  ): Promise<{ admins: AgentAdmins; receipt_id: string | null }> {
    await onAgent(caller, agentId);
    // An added team makes its managers the agent's, so adding one needs the
    // people who manage every team, not just this agent's manager. Taking a
    // team off, and either direction for people, stays with
    // agent.managers.manage.
    if (add && subject.kind === "team") {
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
      subject,
    };
    const result = accepted(
      add ? await store.add(input) : await store.remove(input),
      {
        subject_not_found: () =>
          new SessionServiceError(
            "NOT_FOUND",
            subject.kind === "user"
              ? "No active member of this workspace has that user id"
              : "No team in this workspace has that id",
          ),
      },
    );
    return {
      admins: result.admins,
      receipt_id: result.outcome === "unchanged" ? null : receiptId,
    };
  }

  async function changePerson(
    caller: Caller,
    agentId: string,
    userId: string,
    add: boolean,
  ): Promise<AgentManagersChangeResponse> {
    const subject = { kind: "user", id: userId } as const;
    const { admins, receipt_id } = await change(caller, agentId, subject, add);
    return { ...managersView(admins, await readsEmails(caller)), receipt_id };
  }

  async function changeTeam(
    caller: Caller,
    agentId: string,
    teamId: string,
    add: boolean,
  ): Promise<AgentAdditionalTeamsChangeResponse> {
    const subject = { kind: "team", id: teamId } as const;
    const { admins, receipt_id } = await change(caller, agentId, subject, add);
    return { ...additionalTeamsView(admins), receipt_id };
  }

  async function readAdmins(
    caller: Caller,
    agentId: string,
  ): Promise<AgentAdmins> {
    await requirePermitted(authorization, caller, "agent.settings_read", {
      kind: "agent",
      id: agentId,
    });
    const admins = await store.list(caller.ownerId, agentId);
    if (!admins) throw NOT_FOUND();
    return admins;
  }

  return {
    /** The people named to the agent, and only they. */
    listAgentManagers: async (caller: Caller, agentId: string) =>
      managersView(
        await readAdmins(caller, agentId),
        await readsEmails(caller),
      ),

    /** Whom the agent's managers can name, for whoever may name one. */
    async listAgentManagerCandidates(
      caller: Caller,
      agentId: string,
      query: ListMemberCandidatesQuery,
    ) {
      await onAgent(caller, agentId);
      const { workspaceId } = personOf(caller);
      return candidatesView(
        await store.managerCandidates(workspaceId, agentId, query),
      );
    },

    /** The agent's managing team and the teams added to it. */
    listAgentAdditionalTeams: async (caller: Caller, agentId: string) =>
      additionalTeamsView(await readAdmins(caller, agentId)),

    /**
     * The agents no one manages, read now: an owner's list
     * to name someone from. Never an API key.
     */
    async listAgentsWithoutManager(
      caller: Caller,
    ): Promise<ListAgentsWithoutManagerResponse> {
      await onOwnerless(caller);
      const { workspaceId } = personOf(caller);
      return store.listOwnerless(workspaceId, AGENTS_WITHOUT_MANAGER_LIMIT);
    },

    /**
     * Names a person or a team to manage an agent no one manages. Refused
     * for a disabled person, a deleted team, or a team the naming found no
     * active manager in (one who joins meanwhile may be missed).
     */
    async assignAgentManager(
      caller: Caller,
      agentId: string,
      subject: AgentAdminSubject,
    ): Promise<AssignAgentManagerResponse> {
      await onOwnerless(caller);
      const { userId, workspaceId } = personOf(caller);
      const receiptId = newId();
      const result = accepted(
        await store.assignOwnerless({
          actor: { principal: caller, workspaceId, userId },
          receiptId,
          agentId,
          subject,
        }),
        {
          subject_not_found: () =>
            new SessionServiceError(
              "NOT_FOUND",
              subject.kind === "user"
                ? "No member of this workspace has that user id"
                : "No team in this workspace has that id",
            ),
          actor_inactive: () =>
            new SessionServiceError(
              "FORBIDDEN",
              "The caller no longer holds agent.without_manager.assign",
              undefined,
              { reason_code: "role" },
            ),
        },
      );
      return {
        agent: result.agent,
        receipt_id: receiptId,
      };
    },

    addAgentManager: (caller: Caller, agentId: string, userId: string) =>
      changePerson(caller, agentId, userId, true),
    removeAgentManager: (caller: Caller, agentId: string, userId: string) =>
      changePerson(caller, agentId, userId, false),
    addAgentAdditionalTeam: (caller: Caller, agentId: string, teamId: string) =>
      changeTeam(caller, agentId, teamId, true),
    removeAgentAdditionalTeam: (
      caller: Caller,
      agentId: string,
      teamId: string,
    ) => changeTeam(caller, agentId, teamId, false),

    /**
     * The agents the caller manages or whose managing team they are in. Each
     * row is the store's own judgement, read at this request, and says what
     * the caller may do to that agent.
     */
    async listAssignedAgents(
      caller: Caller,
    ): Promise<ListAssignedAgentsResponse> {
      const { userId, workspaceId } = personOf(caller);
      const rows = await store.listAdministered(
        workspaceId,
        userId,
        TEAM_LIST_LIMIT,
      );
      return {
        items: rows.map(({ agent, relation }) => ({
          ...agent,
          actions: actionsOf(caller, "agent", relation),
        })),
      };
    },
  };
}

export type AgentAdminService = ReturnType<typeof createAgentAdminService>;
