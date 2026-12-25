import type {
  AdminSubjectInactiveReason,
  Agent,
  AgentOwnConnections,
  ManagingTeamChangePreview,
  ManagingTeamKeep,
  ManagingTeamReview,
  ManagingTeamReviewPart,
  OwnerlessReason,
} from "@werft-ai/contracts";
import type { TeamActor } from "./team-store.ts";

/**
 * What a change of managing team cut and stopped, as it is kept. A record a
 * migration wrote for a change made before is `{}`: what it cut is not known.
 */
export type AgentTeamChangeRecord = {
  cut?: AgentOwnConnections;
  routine_ids?: string[];
  removed_admins?: { user_ids: string[]; team_ids: string[] };
  kept_api_key_ids?: string[];
  revoked_api_key_count?: number;
  cancelled_request_count?: number;
};

export type AgentAdminSubject = { kind: "user" | "team"; id: string };

export type AgentAdmins = {
  users: {
    userId: string;
    email: string;
    displayName: string | null;
    createdBy: string | null;
    createdAt: Date;
  }[];
  teams: {
    teamId: string;
    name: string;
    /** Its active members' display names, never anything else of them. */
    memberNames: (string | null)[];
    createdBy: string | null;
    createdAt: Date;
  }[];
  /** The managing team, with the names of those it makes admins. */
  managingTeam: {
    teamId: string;
    name: string;
    memberNames: (string | null)[];
  };
};

/**
 * `subject_not_found`: no live member or live team by that id in the agent's
 * workspace. `unchanged`: already an admin (add) or already not (remove).
 * `last_admin`: the removal would leave an agent of the holding team with no
 * admin row; any other agent's admins are its managing team's members.
 */
export type AgentAdminChangeResult =
  | { outcome: "added" | "removed" | "unchanged"; admins: AgentAdmins }
  | {
      outcome:
        | "not_found"
        | "subject_not_found"
        | "actor_inactive"
        /** A team to add by an actor whose role, read in the transaction, does not manage teams. */
        | "team_not_allowed"
        | "last_admin";
    };

/**
 * `team_not_found`: no live team by that id (for an admin).
 * `team_not_allowed`: anyone else naming a team they are not in.
 * `team_holding`: the team only holds agents that had none before teams were
 * required; no one names it as a destination.
 * `team_empty`: the team has no active member, so the agent would have no
 * admin through it.
 */
export type SetManagingTeamResult =
  | { outcome: "set" | "unchanged"; agent: Agent }
  | { outcome: "team_empty"; agentIds: string[] }
  | {
      outcome:
        | "not_found"
        | "team_not_found"
        | "team_not_allowed"
        | "team_holding"
        | "actor_inactive";
    };

export type PreviewManagingTeamResult =
  | { outcome: "preview"; preview: ManagingTeamChangePreview }
  | {
      outcome:
        | "not_found"
        | "team_not_found"
        | "team_not_allowed"
        | "team_holding"
        | "actor_inactive";
    };

/**
 * `subject_not_found`: no member or team by that id in the workspace.
 * `subject_inactive`: a disabled person, a deleted team, or a team the
 * naming found no active member in.
 * `not_ownerless`: the agent is archived, or someone administers it now.
 * `subject_changing`: the team's members kept changing under the naming
 * (a full sample it read had no active team member left once locked,
 * every attempt); asking again may succeed.
 */
export type AssignOwnerlessResult =
  | { outcome: "assigned"; agent: Agent; admins: AgentAdmins }
  | { outcome: "subject_inactive"; reason: AdminSubjectInactiveReason }
  | {
      outcome:
        | "not_found"
        | "subject_not_found"
        | "not_ownerless"
        | "subject_changing"
        | "actor_inactive";
    };

export interface AgentAdminStore {
  list(workspaceId: string, agentId: string): Promise<AgentAdmins | null>;
  /**
   * Anyone whose role does not hold the right must still administer the
   * agent, re-read under a share lock.
   */
  add(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
  }): Promise<AgentAdminChangeResult>;
  remove(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
  }): Promise<AgentAdminChangeResult>;
  /**
   * Never to null: a managing team is replaced, not cleared. What `keep` does
   * not name is cut in the same transaction (`ManagingTeamKeep`).
   */
  setManagingTeam(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    teamId: string;
    keep: ManagingTeamKeep;
  }): Promise<SetManagingTeamResult>;
  /** What a change to `teamId` would do now, read without holding anything. */
  previewManagingTeamChange(input: {
    actor: TeamActor;
    agentId: string;
    teamId: string;
  }): Promise<PreviewManagingTeamResult>;
  /** The agent's last change of managing team; null when it had none. */
  managingTeamReview(
    workspaceId: string,
    agentId: string,
  ): Promise<ManagingTeamReview | null>;
  /**
   * Marks a part of the change made at `changedAt` as gone through; one that
   * a later change replaced is left as it is.
   */
  reviewManagingTeamChange(input: {
    actor: TeamActor;
    agentId: string;
    part: ManagingTeamReviewPart;
    changedAt: Date;
  }): Promise<
    | { outcome: "reviewed"; review: ManagingTeamReview | null }
    | { outcome: "not_found" | "actor_inactive" }
  >;
  /**
   * The workspace's agents no one live administers now (`ownerless`),
   * earliest `ownerless_since` first and those not yet marked last, at most
   * `limit`, and how many there are.
   */
  listOwnerless(
    workspaceId: string,
    limit: number,
  ): Promise<{
    items: { agent: Agent; reason: OwnerlessReason }[];
    count: number;
  }>;
  /**
   * Names an admin of an agent no one administers, in one transaction that
   * judges the actor's role again and refuses unless the agent has a live
   * admin afterwards.
   */
  assignOwnerless(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
  }): Promise<AssignOwnerlessResult>;
  /** The agents this person administers, directly or through a team. */
  listAdministered(
    workspaceId: string,
    userId: string,
    limit: number,
  ): Promise<Agent[]>;
}
