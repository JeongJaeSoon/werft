import type {
  AgentUsageScope,
  AuthorizationResource,
  RelationTo,
  WorkspaceRole,
} from "@werft-ai/contracts";
import type { UsageReading } from "../agent-reach.ts";
import type { UsageDecision } from "../agent-usage-decision.ts";
import type { TeamActor } from "./team-store.ts";

/**
 * Which agent a resource belongs to and who a person is to it, read for every
 * decision that needs it.
 */
export interface AgentAuthority {
  /** The agent an identified resource belongs to; null for none. */
  agentOf(
    workspaceId: string,
    resource: { kind: AuthorizationResource["kind"]; id: string },
  ): Promise<string | null>;
  /**
   * The strongest relation a live member has to the agent, by a row of their
   * own or through a live team they are in; null for none. What they are to
   * the workspace, and use of the agent, are not in it.
   */
  relationTo(
    workspaceId: string,
    agentId: string,
    userId: string,
  ): Promise<RelationTo<"agent"> | null>;
  /**
   * The relation a live member of the workspace has to one of its live teams;
   * null for none. Without it nobody is anyone to a team.
   */
  relationToTeam?(
    workspaceId: string,
    teamId: string,
    userId: string,
  ): Promise<RelationTo<"team"> | null>;
  /**
   * The agent a release was made for; null for none. Without it a start on
   * a binding or a link that names a release is refused.
   */
  agentOfRelease?(
    workspaceId: string,
    releaseId: string,
  ): Promise<string | null>;
  /**
   * Whether the person behind a caller may use the agent, read
   * without a lock. Without it every agent is open: a deployment with no
   * agent store has no private ones.
   */
  usageOf?(
    workspaceId: string,
    agentId: string,
    who: UsageRequester,
  ): Promise<UsageDecision>;
  /**
   * Every agent of the workspace `usageOf` would allow, in one read. Without
   * it none is known, so no channel's sessions are seen.
   */
  usableAgents?(workspaceId: string, who: UsageRequester): Promise<string[]>;
}

/** The caller as the usage decision sees them. */
export type UsageRequester = {
  /** The person: the user, or a personal key's creator. */
  userId: string | null;
  role: WorkspaceRole | null;
  /** The agent a key is bound to. */
  keyAgentId: string | null;
};

/** A usage read that also says who the requester is to the agent. */
export type AgentUsageReader = (
  workspaceId: string,
  agentId: string,
  who: UsageRequester,
) => Promise<UsageReading>;

/** One agent's usage setting as stored; `teams` is empty for `workspace`. */
export type AgentUsageState = {
  scope: AgentUsageScope;
  teams: { id: string; name: string }[];
  revision: number;
};

/**
 * `unchanged`: the same scope and teams were already stored (no receipt, no
 * revision move). `version_mismatch`: `ifMatch` is not the stored revision;
 * `current` is. `team_not_found`: a listed team is not a live team of the
 * agent's workspace. `team_not_allowed`: an actor whose role does not
 * hold the right listed a team they are not in. `actor_inactive`: the actor no longer
 * manages the agent, read in the write's transaction.
 */
export type PutAgentUsageResult =
  | { outcome: "set" | "unchanged"; usage: AgentUsageState }
  | { outcome: "version_mismatch"; current: number }
  | {
      outcome:
        | "not_found"
        | "actor_inactive"
        | "team_not_found"
        | "team_not_allowed";
    };

export interface AgentUsageStore {
  get(workspaceId: string, agentId: string): Promise<AgentUsageState | null>;
  /**
   * Replaces the whole setting. Anyone whose role does not hold the right
   * must administer the agent, and may list only teams they are in.
   */
  put(input: {
    actor: TeamActor;
    receiptId: string;
    agentId: string;
    scope: AgentUsageScope;
    teamIds: readonly string[];
    ifMatch: number;
  }): Promise<PutAgentUsageResult>;
}
