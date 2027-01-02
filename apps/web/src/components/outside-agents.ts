import { useQuery } from "@tanstack/react-query";
import type { AgentListItem, UsableAgent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { agentsQuery, usableAgentsQuery } from "../api/queries.ts";
import { useCan } from "../auth/guard.tsx";

/**
 * An agent of a list of agents: one whose page the person may read, or one
 * of another team they may only talk to.
 */
export type ListedAgent = AgentListItem | UsableAgent;

/** Whether its page is the person's to read: only then is its state told. */
export const readsAgent = (agent: ListedAgent): agent is AgentListItem =>
  "activation" in agent;

/** The agents the person may start work with; a failed read names none. */
export function useUsableAgents(): readonly UsableAgent[] | undefined {
  const { client } = useWerft();
  return useQuery({
    ...usableAgentsQuery(client),
    enabled: useCan("sessions:write"),
  }).data;
}

/** Those of them the list of agents leaves out. */
export function useOutsideAgents(): readonly UsableAgent[] {
  const { client } = useWerft();
  const agents = useQuery(agentsQuery(client));
  const usable = useUsableAgents();
  // Until the list is read, which of them it holds is not known.
  if (agents.isPending || usable === undefined) return [];
  const listed = new Set(agents.data?.items.map(({ id }) => id));
  return usable.filter(({ id }) => !listed.has(id));
}

/** Name or slug, ignoring case, as the list API's `q` matches. */
export function matchesAgentQuery(
  agent: Pick<ListedAgent, "name" | "slug">,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  return (
    needle === "" ||
    agent.name.toLowerCase().includes(needle) ||
    agent.slug.toLowerCase().includes(needle)
  );
}
