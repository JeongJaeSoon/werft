import type {
  CreateTeamRequest,
  DeleteTeamResponse,
  GetTeamResponse,
  ListMyTeamsQuery,
  ListMyTeamsResponse,
  ListTeamBudgetsQuery,
  ListTeamBudgetsResponse,
  ListTeamsQuery,
  ListTeamsResponse,
  PutTeamBudgetLimitRequest,
  PutTeamBudgetLimitResponse,
  SetTeamManagingChannelRequest,
  SetTeamMemberRoleRequest,
  TeamBudgetLimitResponse,
  TeamChangeResponse,
  TeamDetail as TeamDetailView,
  TeamListItem as TeamListItemView,
  TeamPublicDetail,
  TeamView,
  UpdateTeamRequest,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  Team,
  TeamActor,
  TeamBudgetLimit,
  TeamBudgetPartUsage,
  TeamBudgetUsage,
  TeamDetail,
  TeamListItem,
  TeamStore,
} from "./ports/team-store.ts";
import { requirePermitted, wouldAllow } from "./require-permitted.ts";
import {
  MANAGING_TEAM_EMPTIED,
  NOT_FOUND,
  SessionServiceError,
} from "./service-errors.ts";

// Teams. Reading which teams there are and who is in them asks
// `workspace.read`; every other route asks the policy for `team.manage` on the
// workspace (admin), and the store re-reads that role under a share lock in
// the transaction that writes.

type AgentIds = { agentIds: readonly string[] };

// What each refusal a team store answers becomes, whichever write answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  not_member: NOT_FOUND,
  // The caller's role fell between the decision and the write.
  actor_inactive: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "The caller no longer holds team.manage",
      undefined,
      { reason_code: "role" },
    ),
  name_taken: () =>
    new SessionServiceError(
      "ALREADY_EXISTS",
      "A team by that name already exists in this workspace",
    ),
  member_disabled: () =>
    new SessionServiceError(
      "MEMBER_DISABLED",
      "The member is disabled; reactivate them first",
    ),
  managing_team_emptied: (result: AgentIds) =>
    MANAGING_TEAM_EMPTIED(result.agentIds),
  conflict: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "Agents changed who may use them while the team was archived; try again",
    ),
  manages_agents: (result: AgentIds) =>
    new SessionServiceError(
      "TEAM_MANAGES_AGENTS",
      "The team manages agents; give them another managing team first",
      undefined,
      { agent_ids: result.agentIds },
    ),
  revision_conflict: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "The team's budget limit changed since expected_revision; read it again",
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

export function teamView(team: Team): TeamView {
  return {
    id: team.id,
    workspace_id: team.workspaceId,
    name: team.name,
    member_count: team.memberCount,
    created_by: team.createdBy,
    created_at: team.createdAt.toISOString(),
    revision: team.revision,
    managing_slack_channel_id: team.managingSlackChannelId,
  };
}

// Every member of the workspace reads the leads' names, as in the public view.
function teamListItemView(team: TeamListItem): TeamListItemView {
  return {
    ...teamView(team),
    leads: team.leads.map((lead) => ({
      user_id: lead.userId,
      display_name: lead.displayName,
    })),
  };
}

function detailView(team: TeamDetail): TeamDetailView {
  return {
    ...teamView(team),
    members: team.members.map((member) => ({
      user_id: member.userId,
      email: member.email,
      display_name: member.displayName,
      role: member.role,
      added_by: member.addedBy,
      added_at: member.addedAt.toISOString(),
      disabled_at: member.disabledAt?.toISOString() ?? null,
    })),
  };
}

// The member list is where emails, and who is inactive, are read.
function publicDetailView(team: TeamDetail): TeamPublicDetail {
  return {
    ...teamView(team),
    members: team.members
      .filter((member) => member.disabledAt === null)
      .map((member) => ({
        user_id: member.userId,
        display_name: member.displayName,
        role: member.role,
      })),
  };
}

const budgetLimitView = (limit: TeamBudgetLimit) => ({
  cost_usd: limit.costUsd,
  tokens: limit.tokens,
});

const budgetPartView = (part: TeamBudgetPartUsage) => ({
  spent: part.spent,
  reserved: part.reserved,
  agent_stopped: part.agentStopped,
});

const budgetUsageView = (usage: TeamBudgetUsage) => ({
  period_start: usage.periodStart,
  time_zone: usage.timeZone,
  agent_stop_percent: usage.agentStopPercent,
  estimated_call_count: usage.estimatedCallCount,
  cost_usd: budgetPartView(usage.costUsd),
  tokens: budgetPartView(usage.tokens),
});

export function createTeamService(deps: {
  authorization: AuthorizationPolicy;
  store: TeamStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  async function manager(caller: Caller): Promise<TeamActor> {
    await requirePermitted(authorization, caller, "team.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    // The policy grants team.manage to people only; this keeps a write from
    // ever lacking the person who made it.
    if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person changes a team",
        undefined,
        { reason_code: "role" },
      );
    }
    return { principal: caller, workspaceId, userId };
  }

  /** A signed-in person who is in the team or manages teams, else refused. */
  async function channelNamer(caller: Caller, teamId: string) {
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person names a team's channel",
        undefined,
        { reason_code: "role" },
      );
    }
    if (!(await store.isMember(workspaceId, teamId, userId))) {
      await requirePermitted(authorization, caller, "team.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
    }
    return { userId, workspaceId };
  }

  async function changeMember(
    caller: Caller,
    teamId: string,
    userId: string,
    add: boolean,
  ): Promise<TeamChangeResponse> {
    const actor = await manager(caller);
    const receiptId = newId();
    const input = { actor, receiptId, teamId, userId };
    const result = accepted(
      add ? await store.addMember(input) : await store.removeMember(input),
      {
        not_member: () =>
          new SessionServiceError(
            "NOT_FOUND",
            "No active member of this workspace has that user id",
          ),
      },
    );
    return {
      team: teamView(result.team),
      receipt_id: result.outcome === "unchanged" ? null : receiptId,
    };
  }

  return {
    async listTeams(
      caller: Caller,
      query: ListTeamsQuery,
    ): Promise<ListTeamsResponse> {
      await requirePermitted(authorization, caller, "workspace.read", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const page = await store.list(caller.ownerId, query);
      return {
        items: page.items.map(teamListItemView),
        next_cursor: page.nextCursor,
      };
    },

    // Reading one's own membership asks no policy, as with administered agents.
    async listMyTeams(
      caller: Caller,
      query: ListMyTeamsQuery,
    ): Promise<ListMyTeamsResponse> {
      const userId = caller.actor?.userId;
      const workspaceId = caller.actor?.workspaceId;
      if (
        caller.subject.principal?.kind !== "user" ||
        !userId ||
        !workspaceId
      ) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a signed-in person belongs to a team",
          undefined,
          { reason_code: "role" },
        );
      }
      const page = await store.listJoined(workspaceId, userId, query);
      return {
        items: page.items.map(({ id, name, role }) => ({ id, name, role })),
        next_cursor: page.nextCursor,
      };
    },

    // A team's own members read all of it asking no policy, as with their
    // list of teams, and so do those who manage teams; any other member of
    // the workspace reads its public view. Changing it stays with managers.
    async getTeam(caller: Caller, teamId: string): Promise<GetTeamResponse> {
      const userId = caller.actor?.userId;
      const workspaceId = caller.actor?.workspaceId;
      const workspace = { kind: "workspace", id: caller.ownerId } as const;
      const member =
        caller.subject.principal?.kind === "user" &&
        !!userId &&
        !!workspaceId &&
        (await store.isMember(workspaceId, teamId, userId));
      const whole =
        member ||
        (await wouldAllow(authorization, caller, "team.manage", workspace));
      if (!whole) {
        await requirePermitted(
          authorization,
          caller,
          "workspace.read",
          workspace,
        );
      }
      const team = await store.get(caller.ownerId, teamId);
      if (!team) throw NOT_FOUND();
      return whole ? detailView(team) : publicDetailView(team);
    },

    async createTeam(
      caller: Caller,
      request: CreateTeamRequest,
    ): Promise<TeamChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.create({
          actor,
          receiptId,
          teamId: newId(),
          name: request.name,
        }),
      );
      return { team: teamView(result.team), receipt_id: receiptId };
    },

    async renameTeam(
      caller: Caller,
      teamId: string,
      request: UpdateTeamRequest,
    ): Promise<TeamChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.rename({ actor, receiptId, teamId, name: request.name }),
      );
      return {
        team: teamView(result.team),
        receipt_id: result.outcome === "unchanged" ? null : receiptId,
      };
    },

    // Whoever may name the team's channel may search the channels to pick
    // from: the same rule, so the picker never offers what the PUT would
    // refuse. A team that is not there, or is another workspace's, is not
    // found, as the PUT answers; the refusal for the role comes first, so a
    // person who may not name it learns nothing of which teams exist.
    async requireChannelSearch(caller: Caller, teamId: string): Promise<void> {
      const { workspaceId } = await channelNamer(caller, teamId);
      if (!(await store.get(workspaceId, teamId))) throw NOT_FOUND();
    },

    // The team's own members name it as well as the managers: they administer
    // its agents, and the first one published asks for it.
    async setManagingChannel(
      caller: Caller,
      teamId: string,
      request: SetTeamManagingChannelRequest,
    ): Promise<TeamChangeResponse> {
      const { userId, workspaceId } = await channelNamer(caller, teamId);
      const receiptId = newId();
      const result = accepted(
        await store.setManagingChannel({
          actor: { principal: caller, workspaceId, userId },
          receiptId,
          teamId,
          channelId: request.channel_id,
        }),
        {
          actor_inactive: () =>
            new SessionServiceError(
              "FORBIDDEN",
              "The caller is no longer a team member or an admin",
              undefined,
              { reason_code: "role" },
            ),
        },
      );
      return {
        team: teamView(result.team),
        receipt_id: result.outcome === "unchanged" ? null : receiptId,
      };
    },

    async deleteTeam(
      caller: Caller,
      teamId: string,
    ): Promise<DeleteTeamResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      accepted(await store.delete({ actor, receiptId, teamId }));
      return { receipt_id: receiptId };
    },

    async setTeamMemberRole(
      caller: Caller,
      teamId: string,
      userId: string,
      request: SetTeamMemberRoleRequest,
    ): Promise<TeamChangeResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.setMemberRole({
          actor,
          receiptId,
          teamId,
          userId,
          role: request.role,
        }),
      );
      return {
        team: teamView(result.team),
        receipt_id: result.outcome === "unchanged" ? null : receiptId,
      };
    },

    // Read and changed by those who manage teams alone: a team's own members
    // do not see what their agent may spend.
    async getTeamBudgetLimit(
      caller: Caller,
      teamId: string,
    ): Promise<TeamBudgetLimitResponse> {
      await manager(caller);
      const read = await store.getBudgetLimit(caller.ownerId, teamId);
      if (!read) throw NOT_FOUND();
      return {
        team_id: teamId,
        limit: budgetLimitView(read.limit),
        revision: read.revision,
        usage: budgetUsageView(read.usage),
      };
    },

    async listTeamBudgets(
      caller: Caller,
      query: ListTeamBudgetsQuery,
    ): Promise<ListTeamBudgetsResponse> {
      await manager(caller);
      const page = await store.listBudgets(caller.ownerId, query);
      return {
        items: page.items.map((team) => ({
          team_id: team.id,
          name: team.name,
          limit: budgetLimitView(team.limit),
          revision: team.revision,
          usage: budgetUsageView(team.usage),
          days: team.days.map((day) => ({
            date: day.date,
            cost_usd: day.costUsd,
            tokens: day.tokens,
          })),
        })),
        next_cursor: page.nextCursor,
      };
    },

    async putTeamBudgetLimit(
      caller: Caller,
      teamId: string,
      request: PutTeamBudgetLimitRequest,
    ): Promise<PutTeamBudgetLimitResponse> {
      const actor = await manager(caller);
      const receiptId = newId();
      const result = accepted(
        await store.setBudgetLimit({
          actor,
          receiptId,
          teamId,
          limit: { costUsd: request.cost_usd, tokens: request.tokens },
          ...(request.expected_revision === undefined
            ? {}
            : { expectedRevision: request.expected_revision }),
        }),
      );
      return {
        team_id: teamId,
        limit: budgetLimitView(result.limit),
        revision: result.revision,
        receipt_id: result.outcome === "set" ? receiptId : null,
      };
    },

    addTeamMember: (caller: Caller, teamId: string, userId: string) =>
      changeMember(caller, teamId, userId, true),
    removeTeamMember: (caller: Caller, teamId: string, userId: string) =>
      changeMember(caller, teamId, userId, false),
  };
}

export type TeamService = ReturnType<typeof createTeamService>;
