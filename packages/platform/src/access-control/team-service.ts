import type {
  AddTeamMemberRequest,
  CreateTeamRequest,
  DeleteTeamResponse,
  GetTeamResponse,
  ListMemberCandidatesQuery,
  ListMemberCandidatesResponse,
  ListMyTeamsQuery,
  ListMyTeamsResponse,
  ListTeamsQuery,
  ListTeamsResponse,
  SetTeamManagingChannelRequest,
  SetTeamMemberRoleRequest,
  SlackStartChannel,
  TeamChangeResponse,
  TeamDetail as TeamDetailView,
  TeamListItem as TeamListItemView,
  TeamMemberRole,
  TeamPublicDetail,
  TeamView,
  UpdateTeamRequest,
} from "@werft-ai/contracts";
import { TEAM_HAS_ASSIGNMENT } from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  MemberCandidatePage,
  Team,
  TeamActor,
  TeamDetail,
  TeamListItem,
  TeamStore,
} from "./ports/team-store.ts";
import {
  actionsOf,
  requirePermitted,
  wouldAllow,
} from "./require-permitted.ts";
import {
  LAST_TEAM_MANAGER,
  MANAGING_TEAM_EMPTIED,
  NOT_FOUND,
  SessionServiceError,
} from "./service-errors.ts";

// Teams. Reading which teams there are and who is in them asks
// `workspace.read`; making and deleting one asks the policy for `team.manage`
// on the workspace, and a change of one for its own action on that team. The
// store judges the same again under its locks, in the transaction that writes.

type AgentIds = { agentIds: readonly string[] };

// What each refusal a team store answers becomes, whichever write answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  not_member: NOT_FOUND,
  // The caller's role fell between the decision and the write.
  actor_inactive: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "The caller may no longer change this team",
      undefined,
      { reason_code: "role" },
    ),
  team_has_assignment: () =>
    new SessionServiceError(
      "FORBIDDEN",
      "This team has a role or a permission assigned, so only a workspace owner adds or removes its people; ask an owner",
      undefined,
      { reason_code: TEAM_HAS_ASSIGNMENT },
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
  last_team_manager: LAST_TEAM_MANAGER,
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

/**
 * Managing channels as the caller may see them now, in order: no name for a
 * private one they are not in, null for one Slack could say nothing of, within
 * `waitMs` when it is given.
 */
export type ManagingChannels = (
  caller: Caller,
  channelIds: readonly string[],
  waitMs?: number,
) => Promise<readonly (SlackStartChannel | null)[]>;

/** How long the list of teams waits for Slack to name their channels. */
const LIST_CHANNELS_WAIT_MS = 2_000;

/** The team but for its managing channel, which not everyone may be told. */
function teamView(team: Team): TeamView {
  return {
    id: team.id,
    workspace_id: team.workspaceId,
    name: team.name,
    member_count: team.memberCount,
    created_by: team.createdBy,
    created_at: team.createdAt.toISOString(),
    revision: team.revision,
  };
}

// Every member of the workspace reads the managers' names, as in the public view.
function teamListItemView(team: TeamListItem): TeamListItemView {
  return {
    ...teamView(team),
    managers: team.managers.map((manager) => ({
      user_id: manager.userId,
      display_name: manager.displayName,
    })),
  };
}

function detailView(team: TeamDetail, emails: boolean): TeamDetailView {
  return {
    ...teamView(team),
    members: team.members.map((member) => ({
      user_id: member.userId,
      ...(emails && { email: member.email }),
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

export function candidatesView(
  page: MemberCandidatePage | null,
): ListMemberCandidatesResponse {
  if (!page) throw NOT_FOUND();
  return {
    items: page.items.map((person) => ({
      user_id: person.userId,
      display_name: person.displayName,
    })),
    next_cursor: page.nextCursor,
  };
}

export function createTeamService(deps: {
  authorization: AuthorizationPolicy;
  store: TeamStore;
  /** Absent, a team's channel is told of as one Slack could say nothing of. */
  channels?: ManagingChannels;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  /** Each team as `view` has it, with its managing channel as `caller` may see it. */
  async function told<T extends Team, V extends TeamView>(
    caller: Caller,
    teams: readonly T[],
    view: (team: T) => V,
    waitMs?: number,
  ): Promise<V[]> {
    const ids = teams.flatMap((team) => team.managingSlackChannelId ?? []);
    const answers =
      ids.length === 0
        ? []
        : ((await deps.channels?.(caller, ids, waitMs)) ?? []);
    return teams.map((team) => {
      const id = team.managingSlackChannelId;
      if (id === null)
        return {
          ...view(team),
          managing_slack_channel_id: null,
          managing_slack_channel: null,
        };
      const channel = answers[ids.indexOf(id)] ?? {
        name: null,
        is_private: null,
      };
      return {
        ...view(team),
        ...(channel.name === null ? {} : { managing_slack_channel_id: id }),
        managing_slack_channel: channel,
      };
    });
  }

  async function changed(
    caller: Caller,
    result: { outcome: string; team: Team },
    receiptId: string,
  ): Promise<TeamChangeResponse> {
    const [team] = await told(caller, [result.team], teamView);
    return {
      team: team as TeamView,
      receipt_id: result.outcome === "unchanged" ? null : receiptId,
    };
  }

  type TeamAction = "team.members.manage" | "team.channel.manage";

  /** One who may make and delete teams, or do `on.action` to that team. */
  async function manager(
    caller: Caller,
    on?: { teamId: string; action: TeamAction },
  ): Promise<TeamActor> {
    await (on
      ? requirePermitted(authorization, caller, on.action, {
          kind: "team",
          id: on.teamId,
        })
      : requirePermitted(authorization, caller, "team.manage", {
          kind: "workspace",
          id: caller.ownerId,
        }));
    const userId = caller.actor?.userId;
    const workspaceId = caller.actor?.workspaceId;
    // The policy grants these to people only; this keeps a write from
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

  async function changeMember(
    caller: Caller,
    teamId: string,
    userId: string,
    add: boolean,
    role?: TeamMemberRole,
  ): Promise<TeamChangeResponse> {
    const actor = await manager(caller, {
      teamId,
      action: "team.members.manage",
    });
    const receiptId = newId();
    const input = { actor, receiptId, teamId, userId, role };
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
    return changed(caller, result, receiptId);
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
        items: await told(
          caller,
          page.items,
          teamListItemView,
          LIST_CHANNELS_WAIT_MS,
        ),
        next_cursor: page.nextCursor,
        total: page.total,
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
        // Names alone: who to ask. The member list stays the owners'.
        owners: (await store.workspaceAdmins(workspaceId)).map((admin) => ({
          display_name: admin.displayName,
          primary_owner: admin.primaryOwner,
        })),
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
      // Emails are for those who read the member list.
      const emails =
        whole &&
        (await wouldAllow(authorization, caller, "member.manage", workspace));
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
      const relation =
        team.members.find(
          (one) => one.userId === userId && one.disabledAt === null,
        )?.role ?? null;
      const actions = actionsOf(caller, "team", relation);
      const [view] = await told(caller, [team], (one) =>
        whole ? detailView(one, emails) : publicDetailView(one),
      );
      return {
        ...(view as TeamDetailView | TeamPublicDetail),
        actions,
        ...(actions.includes("team.members.manage") && {
          has_assignment: team.hasAssignment,
        }),
      };
    },

    /** Whom the team can take in, for whoever may add someone to it. */
    async listTeamMemberCandidates(
      caller: Caller,
      teamId: string,
      query: ListMemberCandidatesQuery,
    ): Promise<ListMemberCandidatesResponse> {
      const { workspaceId } = await manager(caller, {
        teamId,
        action: "team.members.manage",
      });
      return candidatesView(
        await store.memberCandidates(workspaceId, teamId, query),
      );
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
      return changed(caller, result, receiptId);
    },

    async renameTeam(
      caller: Caller,
      teamId: string,
      request: UpdateTeamRequest,
    ): Promise<TeamChangeResponse> {
      const actor = await manager(caller, {
        teamId,
        action: "team.members.manage",
      });
      const receiptId = newId();
      const result = accepted(
        await store.rename({ actor, receiptId, teamId, name: request.name }),
      );
      return changed(caller, result, receiptId);
    },

    // Whoever may name the team's channel may search the channels to pick
    // from: the same rule, so the picker never offers what the PUT would
    // refuse. A team that is not there, or is another workspace's, is not
    // found, as the PUT answers; the refusal for the role comes first, so a
    // person who may not name it learns nothing of which teams exist.
    async requireChannelSearch(caller: Caller, teamId: string): Promise<void> {
      const { workspaceId } = await manager(caller, {
        teamId,
        action: "team.channel.manage",
      });
      if (!(await store.get(workspaceId, teamId))) throw NOT_FOUND();
    },

    // Everyone in the team names it: the first of its agents published asks
    // for it.
    async setManagingChannel(
      caller: Caller,
      teamId: string,
      request: SetTeamManagingChannelRequest,
    ): Promise<TeamChangeResponse> {
      const actor = await manager(caller, {
        teamId,
        action: "team.channel.manage",
      });
      const receiptId = newId();
      const result = accepted(
        await store.setManagingChannel({
          actor,
          receiptId,
          teamId,
          channelId: request.channel_id,
        }),
        {
          actor_inactive: () =>
            new SessionServiceError(
              "FORBIDDEN",
              "The caller is no longer a team member or an owner",
              undefined,
              { reason_code: "role" },
            ),
        },
      );
      return changed(caller, result, receiptId);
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
      const actor = await manager(caller, {
        teamId,
        action: "team.members.manage",
      });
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
      return changed(caller, result, receiptId);
    },

    addTeamMember: (
      caller: Caller,
      teamId: string,
      { user_id, role }: AddTeamMemberRequest,
    ) => changeMember(caller, teamId, user_id, true, role),
    removeTeamMember: (caller: Caller, teamId: string, userId: string) =>
      changeMember(caller, teamId, userId, false),
  };
}

export type TeamService = ReturnType<typeof createTeamService>;
