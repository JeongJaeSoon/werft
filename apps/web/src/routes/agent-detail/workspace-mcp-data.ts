import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../../api/queries.ts";
import { mcpServerTitle } from "../../components/mcp-server-mark.tsx";

export const agentWorkspaceMcpKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-workspace-mcp", agentId);

export function agentWorkspaceMcpQuery(client: ApiClient, agentId: string) {
  return queryOptions({
    queryKey: agentWorkspaceMcpKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/mcp/workspace-servers", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
}

/**
 * What the head calls the server whose page an address opens, by its name
 * there. Read from the cache the page fills.
 */
export function useAgentMcpTitle(
  agentId: string,
  name: string | undefined,
): string | undefined {
  const { client } = useWerft();
  const { data } = useQuery({
    ...agentWorkspaceMcpQuery(client, agentId),
    enabled: false,
  });
  const server = data?.items.find((one) => one.name === name);
  return server ? mcpServerTitle(server) : name;
}
