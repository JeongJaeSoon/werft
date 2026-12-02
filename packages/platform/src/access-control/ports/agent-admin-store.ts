import type {
  AdminSubjectInactiveReason,
  Agent,
  OwnerlessReason,
  WorkspaceRole,
} from "@werft-ai/contracts";
import type { TeamActor } from "./team-store.ts";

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
    createdBy: string | null;
    createdAt: Date;
  }[];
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
        /** A team to add by an actor whose role, read in the transaction, is not in `managerRoles`. */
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
   * `managerRoles` are the roles that hold the right outright; anyone else
   * must still administer the agent, re-read under a share lock.
   */
  add(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<AgentAdminChangeResult>;
  remove(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<AgentAdminChangeResult>;
  /** Never to null: a managing team is replaced, not cleared. */
  setManagingTeam(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    teamId: string;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<SetManagingTeamResult>;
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
   * re-reads the actor's role against `managerRoles` and refuses unless the
   * agent has a live admin afterwards.
   */
  assignOwnerless(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<AssignOwnerlessResult>;
  /** The agents this person administers, directly or through a team. */
  listAdministered(
    workspaceId: string,
    userId: string,
    limit: number,
  ): Promise<Agent[]>;
}
