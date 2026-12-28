import type {
  ListMemberCandidatesQuery,
  ListTeamsQuery,
  PaginationQuery,
  TeamMemberRole,
} from "@werft-ai/contracts";
import type { Principal } from "../index.ts";

export type TeamPage<T> = { items: T[]; nextCursor: string | null };

/** People to pick one from, for a reader the member list may be closed to. */
export type MemberCandidatePage = TeamPage<{
  userId: string;
  displayName: string | null;
}>;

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

/** An active manager of a team, as every member of the workspace reads one. */
export type TeamLead = { userId: string; displayName: string | null };

/** A team as the list reads it: its active managers, earliest added first. */
export type TeamListItem = Team & { managers: TeamLead[] };

export type TeamMember = {
  userId: string;
  email: string;
  displayName: string | null;
  role: TeamMemberRole;
  addedBy: string | null;
  addedAt: Date;
  disabledAt: Date | null;
};

export type TeamDetail = Team & {
  members: TeamMember[];
  /** The permissions name the team: only an owner adds or removes its people. */
  hasAssignment: boolean;
};

/**
 * Who is changing a team. Each write re-reads, under a share lock, that this
 * person is live and may still make it.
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
 * `last_team_manager`: people would be left in the team and none of them
 * would manage it, so nothing is written.
 * `not_member`: the person is not a live member of the team's workspace.
 * `unchanged`: already in (add) or already out (remove); no receipt.
 * `member_disabled`: the person's membership or account is off, so a remove
 * or a role change on them is refused and nothing is written.
 * `team_has_assignment`: the team has a role or a permission assigned and the
 * actor is no owner; add and remove alone answer it.
 */
export type TeamMembershipResult =
  | { outcome: "added" | "removed" | "changed" | "unchanged"; team: Team }
  | { outcome: "managing_team_emptied"; agentIds: string[] }
  | {
      outcome:
        | "not_found"
        | "not_member"
        | "actor_inactive"
        | "last_team_manager"
        | "member_disabled"
        | "team_has_assignment";
    };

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
  /**
   * As `role`, a member unless it says; the first active person of a team
   * nobody manages manages it whatever it says.
   */
  addMember(
    input: Write & {
      teamId: string;
      userId: string;
      role?: TeamMemberRole | undefined;
    },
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
   * is given, and how many they are over every page; a malformed cursor
   * throws InvalidCursorError.
   */
  list(
    workspaceId: string,
    query: ListTeamsQuery,
  ): Promise<TeamPage<TeamListItem> & { total: number }>;
  get(workspaceId: string, teamId: string): Promise<TeamDetail | null>;
  /** The active members not in the team; null when there is no such team. */
  memberCandidates(
    workspaceId: string,
    teamId: string,
    query: ListMemberCandidatesQuery,
  ): Promise<MemberCandidatePage | null>;
  /** One page of the live teams a live member of the workspace is in now. */
  listJoined(
    workspaceId: string,
    userId: string,
    query: PaginationQuery,
  ): Promise<TeamPage<Pick<Team, "id" | "name"> & { role: TeamMemberRole }>>;
  /** The workspace's live admins by name, which any member may read. */
  workspaceAdmins(
    workspaceId: string,
  ): Promise<{ displayName: string | null; primaryOwner: boolean }[]>;
  /** Whether listJoined would name this team for this person. */
  isMember(
    workspaceId: string,
    teamId: string,
    userId: string,
  ): Promise<boolean>;
}
