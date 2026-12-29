import { useQueries, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  AgentBudgetLimitResponse,
  OverviewResponse,
} from "@werft-ai/contracts";
import { readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { administeredAgentsQuery, scopedKey } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { agentBudgetsQuery } from "./agent-budgets-data.ts";
import { agentBudgetQuery } from "./agent-detail/budget.tsx";

/** When the reader's day began, by their own clock. */
export function dayStart(now: number): string {
  const day = new Date(now);
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
  ).toISOString();
}

export function overviewQuery(client: ApiClient, now: number) {
  const since = dayStart(now);
  return {
    queryKey: scopedKey(client, "overview", since),
    queryFn: () =>
      unwrap(
        client.GET("/v1/overview", { params: { query: { since } } }),
      ) as Promise<OverviewResponse>,
    refetchInterval: readOnceMore(30_000),
    retry: false,
  };
}

/**
 * Whose overview this is: a workspace owner's is of every agent, an agent
 * manager's of the agents they administer, and nobody else has one.
 */
export function useOverviewReader() {
  const { client } = useWerft();
  const admin = useRole() === "admin";
  const administered = useQuery({
    ...administeredAgentsQuery(client),
    enabled: !admin,
  });
  const reader: "admin" | "agent_admin" | "none" | undefined = admin
    ? "admin"
    : administered.data === undefined
      ? undefined
      : administered.data.items.length > 0
        ? "agent_admin"
        : "none";
  return { reader, administered };
}

/** One agent's budget for the month and what it has spent of it. */
export interface AgentMonth
  extends Pick<AgentBudgetLimitResponse, "limit" | "usage"> {
  readonly id: string;
  readonly name: string;
}

/**
 * The agents' budgets: every agent's in one list for a workspace owner, and
 * those of the `named` agents for an agent manager, who may read no others.
 */
export function useAgentMonths(
  everyAgent: boolean,
  named: readonly { readonly id: string; readonly name: string }[],
) {
  const { client } = useWerft();
  const all = useQuery({ ...agentBudgetsQuery(client), enabled: everyAgent });
  const each = useQueries({
    queries: (everyAgent ? [] : named).map(({ id }) =>
      agentBudgetQuery(client, id),
    ),
  });
  const months: AgentMonth[] = everyAgent
    ? (all.data ?? []).map(({ agent_id: id, name, limit, usage }) => ({
        id,
        name,
        limit,
        usage,
      }))
    : named.flatMap(({ id, name }, index) => {
        const data = each[index]?.data;
        return data ? [{ id, name, limit: data.limit, usage: data.usage }] : [];
      });
  return { months, reads: everyAgent ? [all] : each };
}
