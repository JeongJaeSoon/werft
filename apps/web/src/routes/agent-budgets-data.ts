import { type ApiClient, unwrap } from "@werft-ai/client";
import type { ListAgentBudgetsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";

export type AgentBudgetRow = ListAgentBudgetsResponse["items"][number];

const PAGE = 100;

/** Every page: the table is ordered by state and the charts add them all up. */
async function readBudgets(client: ApiClient): Promise<AgentBudgetRow[]> {
  // An agent renamed between two pages can come twice.
  const agents = new Map<string, AgentBudgetRow>();
  let cursor: string | undefined;
  do {
    const page: ListAgentBudgetsResponse = await unwrap(
      client.GET("/v1/agent-budgets", {
        params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
      }),
    );
    for (const agent of page.items) agents.set(agent.agent_id, agent);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return [...agents.values()];
}

export function agentBudgetsQuery(client: ApiClient) {
  return {
    queryKey: scopedKey(client, "agent-budgets"),
    queryFn: () => readBudgets(client),
    retry: false as const,
  };
}
