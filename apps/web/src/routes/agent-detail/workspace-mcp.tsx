import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  AgentWorkspaceMcpServer,
  AgentWorkspaceMcpServerList,
  PutAgentWorkspaceMcpServersResponse,
  PutAgentWorkspaceMcpToolsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  RowLines,
  RowList,
  RowListItem,
  Section,
  Switch,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { scopedKey } from "../../api/queries.ts";
import { permissionReason, refusalText, useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { isMessageKey, useI18n } from "../../i18n/i18n.tsx";
import {
  MCP_LEFT_OUT_MESSAGE,
  MCP_STATE_BADGE,
} from "../workspace-mcp-servers.tsx";
import {
  AgentConnection,
  useAgentMcpConnected,
} from "./agent-mcp-connection.tsx";
import { AgentWorkspaceMcpTools } from "./workspace-mcp-tools.tsx";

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

export function AgentWorkspaceMcp({
  agentId,
  result,
  onOutcome,
}: {
  readonly agentId: string;
  readonly result: ReactNode;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const servers = useQuery(agentWorkspaceMcpQuery(client, agentId));
  useAgentMcpConnected(onOutcome);
  const refuse = async (error: ApiError) => {
    const key = `agentWorkspaceMcp.error.${String(reasonCode(error))}`;
    onOutcome({
      kind: "error",
      text: isMessageKey(key)
        ? t(key)
        : refusalText(t, error, "agent.manage", role),
    });
    await cache.invalidateQueries({
      queryKey: agentWorkspaceMcpKey(client, agentId),
    });
  };
  const save = useMutation<
    PutAgentWorkspaceMcpServersResponse,
    ApiError,
    { readonly ids: readonly string[]; readonly seen: readonly string[] }
  >({
    mutationFn: ({ ids, seen }) =>
      unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers", {
          params: { path: { id: agentId } },
          body: { server_ids: [...ids], seen_server_ids: [...seen] },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: (answer) => {
      cache.setQueryData<AgentWorkspaceMcpServerList>(
        agentWorkspaceMcpKey(client, agentId),
        answer.servers,
      );
      onOutcome({ kind: "notice", text: t("agentWorkspaceMcp.saved") });
    },
    onError: refuse,
  });
  const block = useMutation<
    PutAgentWorkspaceMcpToolsResponse,
    ApiError,
    {
      readonly server: AgentWorkspaceMcpServer;
      readonly blocked: readonly string[];
    }
  >({
    mutationFn: ({ server, blocked }) =>
      unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools", {
          params: { path: { id: agentId, server_id: server.server_id } },
          body: {
            tool_choices: Object.fromEntries(
              blocked.map((name) => [name, "block" as const]),
            ),
          },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: (answer, { server }) => {
      cache.setQueryData<AgentWorkspaceMcpServerList>(
        agentWorkspaceMcpKey(client, agentId),
        answer.servers,
      );
      onOutcome({
        kind: "notice",
        text: t(
          answer.receipt_id === null
            ? "agentWorkspaceMcp.tools.unchanged"
            : "agentWorkspaceMcp.tools.saved",
          { name: server.name },
        ),
      });
    },
    onError: refuse,
  });
  const busy = save.isPending || block.isPending;

  const title = t("agentWorkspaceMcp.title");
  if (servers.isPending)
    return (
      <Section title={title}>
        <div className={SECTION_BODY}>
          <StatusScreen kind="loading" />
        </div>
      </Section>
    );
  if (servers.isError)
    return (
      <Section title={title}>
        <div className={SECTION_BODY}>
          {isApiError(servers.error, "FORBIDDEN") ? (
            <Text variant="sub">
              {permissionReason(t, "agent.manage", role)}
            </Text>
          ) : (
            <LoadFailure
              error={servers.error}
              onRetry={() => void servers.refetch()}
            />
          )}
        </div>
      </Section>
    );

  const { items } = servers.data;
  const on = items.filter((item) => item.on).map((item) => item.server_id);
  const toggle = (server: AgentWorkspaceMcpServer, next: boolean) => {
    if (busy) return;
    save.mutate({
      ids: next
        ? [...on, server.server_id]
        : on.filter((id) => id !== server.server_id),
      seen: items.map((item) => item.server_id),
    });
  };

  return (
    <Section title={title} description={t("agentWorkspaceMcp.description")}>
      <div className={SECTION_BODY}>
        {result}
        {items.length === 0 ? (
          <Text variant="sub">{t("agentWorkspaceMcp.empty")}</Text>
        ) : (
          <>
            <RowList aria-label={title}>
              {items.map((server) => (
                <ServerRow
                  key={server.server_id}
                  server={server}
                  locked={!manages}
                  busy={busy}
                  onToggle={(next) => toggle(server, next)}
                  onBlock={(blocked) => block.mutate({ server, blocked })}
                  connection={
                    server.agent_connection ? (
                      <AgentConnection
                        agentId={agentId}
                        server={server}
                        connection={server.agent_connection}
                        manages={manages}
                        onServers={(next) =>
                          cache.setQueryData<AgentWorkspaceMcpServerList>(
                            agentWorkspaceMcpKey(client, agentId),
                            next,
                          )
                        }
                        onRefused={() => void servers.refetch()}
                        onOutcome={onOutcome}
                      />
                    ) : null
                  }
                />
              ))}
            </RowList>
            <Text variant="sub">{t("agentWorkspaceMcp.denyHint")}</Text>
          </>
        )}
      </div>
    </Section>
  );
}

function ServerRow({
  server,
  locked,
  busy,
  onToggle,
  onBlock,
  connection,
}: {
  readonly server: AgentWorkspaceMcpServer;
  readonly locked: boolean;
  readonly busy: boolean;
  readonly connection: ReactNode;
  readonly onToggle: (next: boolean) => void;
  readonly onBlock: (blocked: readonly string[]) => void;
}) {
  const { t } = useI18n();
  const caveat = server.unchecked
    ? t("workspaceMcp.unchecked.agent")
    : server.state === "none"
      ? t("agentWorkspaceMcp.notConnected")
      : server.state === "needs_reauth"
        ? t("agentWorkspaceMcp.needsReauth")
        : null;
  return (
    <RowListItem>
      <RowLines>
        <div className="flex flex-wrap items-center gap-2">
          <Text as="span" weight="medium" className="wrap-anywhere">
            <Code size="inherit">{server.name}</Code>
          </Text>
          {server.unchecked ? (
            <Badge variant="amber">{t("workspaceMcp.unchecked.check")}</Badge>
          ) : (
            <Badge variant={MCP_STATE_BADGE[server.state]}>
              {t(`workspaceMcp.state.${server.state}`)}
            </Badge>
          )}
        </div>
        <Text as="span" variant="meta" className="wrap-anywhere">
          {server.unchecked
            ? t("workspaceMcp.unchecked.toolsUnread")
            : t("workspaceMcp.tools", { count: String(server.tool_count) })}
          {server.connected_by
            ? ` · ${t("agentWorkspaceMcp.actingAs", {
                name: server.connected_by.display_name,
              })}`
            : ""}
        </Text>
        {caveat ? (
          <Text as="span" variant="meta">
            {caveat}
          </Text>
        ) : null}
        {server.on && server.session_left_out ? (
          <Text as="span" variant="meta">
            {t(MCP_LEFT_OUT_MESSAGE[server.session_left_out])}
          </Text>
        ) : null}
        {connection}
        {server.unchecked ? null : (
          <AgentWorkspaceMcpTools
            server={server}
            locked={locked}
            busy={busy}
            onBlock={onBlock}
          />
        )}
      </RowLines>
      <Switch
        aria-label={t("agentWorkspaceMcp.toggle", { name: server.name })}
        checked={server.on}
        disabled={locked}
        aria-disabled={busy || undefined}
        onCheckedChange={(next) => {
          if (!busy) onToggle(next);
        }}
      />
    </RowListItem>
  );
}
