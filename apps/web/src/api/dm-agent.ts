import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type { ReadDmAgentResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { assistantQuery } from "./assistant.ts";
import { agentsQuery, scopedKey } from "./queries.ts";

/**
 * An agent as whoever may use it sees it, the list of agents holding only
 * those the person may read; null for one they may not use or never there.
 */
export const dmAgentQuery = (client: ApiClient, agentId: string) =>
  queryOptions({
    // Under "agents": read again with them, so that use that ended shows.
    queryKey: scopedKey(client, "agents", { dm: agentId }),
    queryFn: async (): Promise<ReadDmAgentResponse | null> => {
      try {
        return (await unwrap(
          client.GET("/v1/agents/{id}/dm", {
            params: { path: { id: agentId } },
          }),
        )) as ReadDmAgentResponse;
      } catch (error) {
        if (isApiError(error, "NOT_FOUND")) return null;
        throw error;
      }
    },
  });

/**
 * Whom the person's own conversation at `/dm/$agentId` is with: an agent, or
 * their assistant. Neither, with nothing pending or failed: it does not open.
 */
export function useDmAgent(agentId: string, enabled = true) {
  const { client } = useWerft();
  const agents = useQuery({ ...agentsQuery(client), enabled });
  const listed = agents.data?.items.find((item) => item.id === agentId);
  const others = useQuery({
    ...assistantQuery(client),
    enabled: enabled && agents.data !== undefined && listed === undefined,
  });
  const assistant = others.data?.assistant;
  const isAssistant = assistant?.id === agentId;
  const used = useQuery({
    ...dmAgentQuery(client, agentId),
    enabled:
      enabled &&
      listed === undefined &&
      others.data !== undefined &&
      !isAssistant,
  });
  const reads = [agents, others, used];
  return {
    agent: listed ?? (isAssistant ? undefined : (used.data ?? undefined)),
    assistant:
      isAssistant && assistant.usable && assistant.ready
        ? assistant
        : undefined,
    pending: reads.some((read) => read.isLoading),
    failed: reads.find((read) => read.data === undefined && read.isError),
  };
}
