import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * How much stands on a server's connection, counted while the window that
 * ends it is open: the workspace's, or one agent's own.
 */
export function McpImpactLine({
  serverId,
  agentId,
}: {
  readonly serverId: string;
  readonly agentId?: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const impact = useQuery({
    queryKey: scopedKey(client, "mcp-impact", serverId, agentId ?? null),
    queryFn: () =>
      unwrap(
        agentId === undefined
          ? client.GET("/v1/workspace/mcp-servers/{id}/impact", {
              params: { path: { id: serverId } },
            })
          : client.GET(
              "/v1/agents/{id}/mcp/workspace-servers/{server_id}/impact",
              { params: { path: { id: agentId, server_id: serverId } } },
            ),
      ),
    // Another opening is another decision: no count from the last one.
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  return (
    <span aria-live="polite" className="mt-2 block font-medium text-foreground">
      {impact.isPending
        ? t("mcpImpact.counting")
        : impact.isError
          ? t("mcpImpact.failed")
          : t(
              agentId === undefined ? "mcpImpact.counts" : "mcpImpact.channels",
              {
                agents: String(impact.data.agents),
                channels: String(impact.data.channels),
                routines: String(impact.data.routines),
              },
            )}
    </span>
  );
}
