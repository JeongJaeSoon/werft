import type { AgentUsageScope } from "@werft-ai/contracts";

// Who may start or feed a session of an agent. Both the policy's
// read and the store's re-decision under lock gather these facts and ask
// decideUsage, so the two cannot drift.

/**
 * Why a requester may use the agent. `decideUsage` picks the one recorded
 * when several hold:
 * - `public`: the agent is open to the workspace.
 * - `team`: a live member of a team the private agent lists.
 * - `workspace`: a workspace owner.
 * - `agent_admin`: the agent's manager, directly, through a lent team, or as a
 *   member of its managing team (only its lead in the holding team).
 * - `manager`: a live member of its managing team who is not its owner.
 * - `agent_key`: a key bound to this very agent.
 */
export const USAGE_BASIS_VALUES = [
  "public",
  "team",
  "workspace",
  "agent_admin",
  "manager",
  "agent_key",
] as const;
export type UsageBasis = (typeof USAGE_BASIS_VALUES)[number];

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
  workspaceManager: boolean;
  directAdmin: boolean;
  /** Live teams the requester is in that the agent lists as users. */
  usageTeams: readonly string[];
  /** Live teams lent to the agent as owners that the requester is in. */
  adminTeams: readonly string[];
  /** The live managing team, when the requester is in it as its owner. */
  managingAdmin: string | null;
  /** The live managing team, when the requester is in it. */
  managingMember: string | null;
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
  if (facts.workspaceManager) {
    return { allowed: true, basis: "workspace", teamId: null };
  }
  if (facts.directAdmin) {
    return { allowed: true, basis: "agent_admin", teamId: null };
  }
  if (facts.adminTeams.length > 0) {
    return {
      allowed: true,
      basis: "agent_admin",
      teamId: first(facts.adminTeams),
    };
  }
  if (facts.managingAdmin !== null) {
    return { allowed: true, basis: "agent_admin", teamId: facts.managingAdmin };
  }
  if (facts.managingMember !== null) {
    return { allowed: true, basis: "manager", teamId: facts.managingMember };
  }
  return { allowed: false };
}
