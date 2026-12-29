import {
  type AgentUsageScope,
  type RelationTo,
  relationHolds,
} from "@werft-ai/contracts";

// Who may start or feed a session of an agent. Both the policy's
// read and the store's re-decision under lock gather these facts and ask
// decideUsage, so the two cannot drift.

/**
 * Why a requester may use the agent. `decideUsage` picks the one recorded
 * when several hold:
 * - `public`: the agent is open to the workspace.
 * - `team`: a live member of a team the private agent lists.
 * - `workspace`: a workspace owner.
 * - `manager`: a manager of the agent, by a row of their own or through a team.
 * - `team_member`: someone else on one of the agent's teams.
 * - `agent_key`: a key bound to this very agent.
 */
export const USAGE_BASIS_VALUES = [
  "public",
  "team",
  "workspace",
  "manager",
  "team_member",
  "agent_key",
] as const;
export type UsageBasis = (typeof USAGE_BASIS_VALUES)[number];

/** What a live team the requester is in makes them to the agent. */
export type TeamStanding = {
  teamId: string;
  relation: Exclude<RelationTo<"agent">, "member">;
};

export type UsageDecision =
  | { allowed: true; basis: UsageBasis; teamId: string | null }
  | { allowed: false };

/** Everything `decideUsage` reads, as of one instant (or one lock). */
export type UsageFacts = {
  scope: AgentUsageScope;
  /** A key bound to this agent: the agent's own. */
  agentKey: boolean;
  /** No person behind the caller (a service key not bound to an agent). */
  personless: boolean;
  /** The workspace's assistant, which works for a person and no one else. */
  assistant: boolean;
  workspaceAdmin: boolean;
  /** Named on the agent itself as one of its managers. */
  named: boolean;
  /** Live teams the requester is in that the agent lists as users. */
  usageTeams: readonly string[];
  /**
   * By the live teams the agent is on that the requester is in: the added
   * ones by id, then the managing team.
   */
  teams: readonly TeamStanding[];
};

const first = (ids: readonly string[]): string | null =>
  [...ids].sort()[0] ?? null;

export function decideUsage(facts: UsageFacts): UsageDecision {
  if (facts.assistant && facts.personless) return { allowed: false };
  if (facts.agentKey) {
    return { allowed: true, basis: "agent_key", teamId: null };
  }
  if (facts.scope === "workspace") {
    return { allowed: true, basis: "public", teamId: null };
  }
  // A key with no person, not bound to this agent, is no one's team.
  if (facts.personless) return { allowed: false };
  if (facts.usageTeams.length > 0) {
    return { allowed: true, basis: "team", teamId: first(facts.usageTeams) };
  }
  if (facts.workspaceAdmin) {
    return { allowed: true, basis: "workspace", teamId: null };
  }
  if (facts.named) {
    return { allowed: true, basis: "manager", teamId: null };
  }
  const managing = facts.teams.find(({ relation }) =>
    relationHolds("agent", relation, "manager"),
  );
  if (managing) {
    return { allowed: true, basis: "manager", teamId: managing.teamId };
  }
  const [team] = facts.teams;
  return team
    ? { allowed: true, basis: "team_member", teamId: team.teamId }
    : { allowed: false };
}
