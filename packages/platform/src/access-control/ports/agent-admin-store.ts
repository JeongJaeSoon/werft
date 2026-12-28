import type {
  AdminSubjectInactiveReason,
  Agent,
  ListMemberCandidatesQuery,
  WithoutManagerReason,
} from "@werft-ai/contracts";
import type { MemberCandidatePage, TeamActor } from "./team-store.ts";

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
    /** Its active managers' display names, never anything else of them. */
    managerNames: (string | null)[];
    createdBy: string | null;
    createdAt: Date;
  }[];
  /** The managing team, with the names of those it makes managers. */
  managingTeam: {
    teamId: string;
    name: string;
    managerNames: (string | null)[];
  };
};

/**
 * `subject_not_found`: no live member or live team by that id in the agent's
 * workspace. `unchanged`: already a manager (add) or already not (remove).
 * `last_manager`: the removal would leave an agent of the holding team with no
 * manager row; any other agent's managers are its managing team's members.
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
        /** The holding team of migration 0243, which is added to no agent. */
        | "team_holding"
        | "last_manager";
    };

/**
 * `subject_not_found`: no member or team by that id in the workspace.
 * `subject_inactive`: a disabled person, a deleted team, or a team the
 * naming found no active manager in.
 * `not_ownerless`: the agent is archived, or someone administers it now.
 * `subject_changing`: the team's members kept changing under the naming
 * (a full sample it read had no active team manager left once locked,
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
        | "team_holding"
        | "actor_inactive";
    };

export interface AgentAdminStore {
  list(workspaceId: string, agentId: string): Promise<AgentAdmins | null>;
  /** The active members not named its managers; null when there is no such agent. */
  managerCandidates(
    workspaceId: string,
    agentId: string,
    query: ListMemberCandidatesQuery,
  ): Promise<MemberCandidatePage | null>;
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
   * The workspace's agents no one live administers now (`without_manager`),
   * earliest `without_manager_since` first and those not yet marked last, at most
   * `limit`, and how many there are.
   */
  listOwnerless(
    workspaceId: string,
    limit: number,
  ): Promise<{
    items: { agent: Agent; reason: WithoutManagerReason }[];
    count: number;
  }>;
  /**
   * Names a manager of an agent no one administers, in one transaction that
   * judges the actor's role again and refuses unless the agent has a live
   * manager afterwards.
   */
  assignOwnerless(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    subject: AgentAdminSubject;
  }): Promise<AssignOwnerlessResult>;
  /** The agents this person manages or whose managing team they are in. */
  listAdministered(
    workspaceId: string,
    userId: string,
    limit: number,
  ): Promise<{ agent: Agent; relation: string | null }[]>;
}
