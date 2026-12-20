import type {
  ListTeamsQuery,
  PaginationQuery,
  TeamMemberRole,
} from "@werft-ai/contracts";
import type { Principal } from "../index.ts";

export type TeamPage<T> = { items: T[]; nextCursor: string | null };

export type Team = {
  id: string;
  workspaceId: string;
  name: string;
  createdBy: string | null;
  createdAt: Date;
  revision: number;
  /** Active people only: a disabled member is in no team's count. */
  memberCount: number;
  /** Where the announcements of the agents the team manages go; null: none. */
  managingSlackChannelId: string | null;
};

/** An active lead of a team, as every member of the workspace reads one. */
export type TeamLead = { userId: string; displayName: string | null };

/** A team as the list reads it: its active leads, earliest added first. */
export type TeamListItem = Team & { leads: TeamLead[] };

export type TeamMember = {
  userId: string;
  email: string;
  displayName: string | null;
  role: TeamMemberRole;
  addedBy: string | null;
  addedAt: Date;
  disabledAt: Date | null;
};

export type TeamDetail = Team & { members: TeamMember[] };

/**
 * Who is changing a team. Each write re-reads, under a share lock, that this
 * person is still a live admin of `workspaceId`.
 */
export type TeamActor = {
  principal: Principal;
  workspaceId: string;
  userId: string;
};

type Write = { actor: TeamActor; receiptId: string };

export type CreateTeamResult =
  | { outcome: "created"; team: Team }
  | { outcome: "name_taken" | "actor_inactive" };

export type RenameTeamResult =
  | { outcome: "renamed" | "unchanged"; team: Team }
  | { outcome: "not_found" | "name_taken" | "actor_inactive" };

/**
 * `actor_inactive`: the person is no longer a live admin of the workspace nor
 * a live member of the team. `unchanged`: the channel already was this; no
 * receipt.
 */
export type SetTeamManagingChannelResult =
  | { outcome: "set" | "unchanged"; team: Team }
  | { outcome: "not_found" | "actor_inactive" };

/**
 * `manages_agents`: the team is the managing team of these live agents.
 * `conflict`: agents kept starting to list the team while the archive tried
 * to lock them; nothing was written, so the caller may ask again.
 */
export type DeleteTeamResult =
  | { outcome: "deleted" | "not_found" | "actor_inactive" | "conflict" }
  | { outcome: "manages_agents"; agentIds: string[] };

/**
 * `managing_team_emptied`: removing the person would leave these agents'
 * managing team with no active member, so nothing is written.
 * `not_member`: the person is not a live member of the team's workspace.
 * `unchanged`: already in (add) or already out (remove); no receipt.
 * `member_disabled`: the person's membership or account is off, so a remove
 * or a role change on them is refused and nothing is written.
 */
export type TeamMembershipResult =
  | { outcome: "added" | "removed" | "changed" | "unchanged"; team: Team }
  | { outcome: "managing_team_emptied"; agentIds: string[] }
  | {
      outcome:
        | "not_found"
        | "not_member"
        | "actor_inactive"
        | "member_disabled";
    };

/** A team's monthly budget limit; an unset part limits nothing. */
export type TeamBudgetLimit = { costUsd: number | null; tokens: number | null };

/** One part of the team's account this month. */
export type TeamBudgetPartUsage = {
  spent: number;
  reserved: number;
  /** The agent's own work is refused now; null: this part has no limit. */
  agentStopped: boolean | null;
};

/** The team's account this month, as the budget ledger keeps it. */
export type TeamBudgetUsage = {
  /** YYYY-MM-DD, the month's first day in `timeZone`. */
  periodStart: string;
  /** The installation's budget time zone that cut this month. */
  timeZone: string;
  agentStopPercent: number;
  estimatedCallCount: number;
  costUsd: TeamBudgetPartUsage;
  tokens: TeamBudgetPartUsage;
};

/** The limit and its opaque revision; null revision: no limit row. */
export type TeamBudgetLimitRead = {
  limit: TeamBudgetLimit;
  revision: string | null;
};

/** What the team's account was charged on one day of the month. */
export type TeamBudgetDay = { date: string; costUsd: number; tokens: number };

/** A live team's budget as getBudgetLimit reads it, and its days. */
export type TeamBudget = TeamBudgetLimitRead & {
  id: string;
  name: string;
  usage: TeamBudgetUsage;
  /** Oldest first, days with no charge left out. */
  days: TeamBudgetDay[];
};

/**
 * `unchanged`: the limit already was this; no receipt. `revision_conflict`:
 * the revision now is not the expected one; nothing is written.
 */
export type SetTeamBudgetLimitResult =
  | ({ outcome: "set" | "unchanged" } & TeamBudgetLimitRead)
  | { outcome: "not_found" | "actor_inactive" | "revision_conflict" };

export interface TeamStore {
  create(
    input: Write & { teamId: string; name: string },
  ): Promise<CreateTeamResult>;
  rename(
    input: Write & { teamId: string; name: string },
  ): Promise<RenameTeamResult>;
  /**
   * Names the Slack channel the team's agents announce themselves in, or
   * takes it off with null. Open to the workspace's admins and to the team's
   * own live members, who administer its agents.
   */
  setManagingChannel(
    input: Write & { teamId: string; channelId: string | null },
  ): Promise<SetTeamManagingChannelResult>;
  /**
   * Archives the team and drops every agent it administered; refused while
   * it manages a live agent.
   */
  delete(input: Write & { teamId: string }): Promise<DeleteTeamResult>;
  addMember(
    input: Write & { teamId: string; userId: string },
  ): Promise<TeamMembershipResult>;
  removeMember(
    input: Write & { teamId: string; userId: string },
  ): Promise<TeamMembershipResult>;
  /** `not_found` also when the person is not in the team. */
  setMemberRole(
    input: Write & { teamId: string; userId: string; role: TeamMemberRole },
  ): Promise<TeamMembershipResult>;
  /**
   * One page by name, then id, of the teams whose name contains `q` when it
   * is given; a malformed cursor throws InvalidCursorError.
   */
  list(
    workspaceId: string,
    query: ListTeamsQuery,
  ): Promise<TeamPage<TeamListItem>>;
  get(workspaceId: string, teamId: string): Promise<TeamDetail | null>;
  /**
   * A live team's limit, both parts null when it has none, and its account
   * this month; null: no team.
   */
  getBudgetLimit(
    workspaceId: string,
    teamId: string,
  ): Promise<(TeamBudgetLimitRead & { usage: TeamBudgetUsage }) | null>;
  /**
   * One page by name, then id, of the live teams' budgets; a malformed
   * cursor throws InvalidCursorError.
   */
  listBudgets(
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<TeamPage<TeamBudget>>;
  /**
   * Neither part set takes the team's limit off. With `expectedRevision`
   * (null: no row was read), only that revision is replaced.
   */
  setBudgetLimit(
    input: Write & {
      teamId: string;
      limit: TeamBudgetLimit;
      expectedRevision?: string | null;
    },
  ): Promise<SetTeamBudgetLimitResult>;
  /** One page of the live teams a live member of the workspace is in now. */
  listJoined(
    workspaceId: string,
    userId: string,
    query: PaginationQuery,
  ): Promise<TeamPage<Pick<Team, "id" | "name"> & { role: TeamMemberRole }>>;
  /** Whether listJoined would name this team for this person. */
  isMember(
    workspaceId: string,
    teamId: string,
    userId: string,
  ): Promise<boolean>;
}
