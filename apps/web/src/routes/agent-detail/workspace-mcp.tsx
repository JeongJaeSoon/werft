import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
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
  Code,
  EmptyState,
  MoreLink,
  RowLines,
  RowListItem,
  SettingsSection,
  type StatusDotStatus,
  StatusText,
  Switch,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useRole,
} from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { isMessageKey, useI18n } from "../../i18n/i18n.tsx";
import { MCP_LEFT_OUT_MESSAGE } from "../workspace-mcp-servers.tsx";
import {
  AgentConnection,
  useAgentMcpConnected,
} from "./agent-mcp-connection.tsx";
import { CutBadge, useTeamCut } from "./team-review.tsx";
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

export function AgentWorkspaceMcp({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const managesWorkspace = useHasPermission("workspace.manage");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const servers = useQuery(agentWorkspaceMcpQuery(client, agentId));
  const cut = useTeamCut(agentId);
  useAgentMcpConnected(setOutcome);
  // Each save sends a whole set, so it starts from the set as it is now: one
  // that another person just changed is not put back.
  const latest = async () =>
    (
      await cache.fetchQuery({
        ...agentWorkspaceMcpQuery(client, agentId),
        staleTime: 0,
      })
    ).items;
  const refuse = async (error: ApiError) => {
    const key = `agentWorkspaceMcp.error.${String(reasonCode(error))}`;
    setOutcome({
      kind: "error",
      text: isMessageKey(key)
        ? t(key)
        : isApiError(error, "VERSION_MISMATCH")
          ? t("workspaceMcp.error.VERSION_MISMATCH")
          : refusalText(t, error, "agent.manage", role),
    });
    await cache.invalidateQueries({
      queryKey: agentWorkspaceMcpKey(client, agentId),
    });
  };
  const save = useMutation<
    PutAgentWorkspaceMcpServersResponse,
    ApiError,
    { readonly server: AgentWorkspaceMcpServer; readonly on: boolean }
  >({
    mutationFn: async ({ server, on }) => {
      const items = await latest();
      return unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers", {
          params: { path: { id: agentId } },
          body: {
            server_ids: items
              .filter((item) =>
                item.server_id === server.server_id ? on : item.on,
              )
              .map((item) => item.server_id),
            seen_server_ids: items.map((item) => item.server_id),
          },
        }),
      );
    },
    onMutate: () => setOutcome(null),
    onSuccess: (answer) => {
      cache.setQueryData<AgentWorkspaceMcpServerList>(
        agentWorkspaceMcpKey(client, agentId),
        answer.servers,
      );
      setOutcome({ kind: "notice", text: t("agentWorkspaceMcp.saved") });
    },
    onError: refuse,
  });
  const block = useMutation<
    PutAgentWorkspaceMcpToolsResponse,
    ApiError,
    {
      readonly server: AgentWorkspaceMcpServer;
      readonly tool: string;
      readonly blocked: boolean;
    }
  >({
    mutationFn: async ({ server, tool, blocked }) => {
      const { tools } =
        (await latest()).find((item) => item.server_id === server.server_id) ??
        server;
      const blocks = (names: (of: (typeof tools)[number]) => boolean) =>
        Object.fromEntries(
          tools.filter(names).map(({ name }) => [name, "block" as const]),
        );
      return unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools", {
          params: { path: { id: agentId, server_id: server.server_id } },
          body: {
            tool_choices: blocks(({ name, agent_blocked }) =>
              name === tool ? blocked : agent_blocked,
            ),
            expected_tool_choices: blocks((of) => of.agent_blocked),
          },
        }),
      );
    },
    onMutate: () => setOutcome(null),
    onSuccess: (answer, { server }) => {
      cache.setQueryData<AgentWorkspaceMcpServerList>(
        agentWorkspaceMcpKey(client, agentId),
        answer.servers,
      );
      setOutcome({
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
      <SettingsSection title={title}>
        <StatusScreen kind="loading" />
      </SettingsSection>
    );
  if (servers.isError)
    return (
      <SettingsSection title={title}>
        {isApiError(servers.error, "FORBIDDEN") ? (
          <Text variant="sub">{permissionReason(t, "agent.manage", role)}</Text>
        ) : (
          <LoadFailure
            error={servers.error}
            onRetry={() => void servers.refetch()}
          />
        )}
      </SettingsSection>
    );

  const { items } = servers.data;
  return (
    <SettingsSection
      title={title}
      description={t("agentWorkspaceMcp.description")}
      actions={
        managesWorkspace ? (
          <MoreLink asChild size="control">
            <Link to="/settings/workspace/mcp-servers">
              {t("agentWorkspaceMcp.settings")}
            </Link>
          </MoreLink>
        ) : null
      }
      rows={
        items.length === 0
          ? null
          : items.map((server) => (
              <ServerRow
                key={server.server_id}
                server={server}
                cut={
                  server.agent_connection?.state === "none" &&
                  cut?.mcp_servers.some(
                    (one) => one.server_id === server.server_id,
                  )
                }
                locked={!manages}
                busy={busy}
                onToggle={(on) => save.mutate({ server, on })}
                onBlock={(tool, blocked) =>
                  block.mutate({ server, tool, blocked })
                }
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
                      onOutcome={setOutcome}
                    />
                  ) : null
                }
              />
            ))
      }
    >
      <OutcomeLine outcome={outcome} live />
      {items.length === 0 ? (
        <EmptyState framed size="sm" title={t("agentWorkspaceMcp.empty")} />
      ) : null}
    </SettingsSection>
  );
}

const STATE_DOT = {
  none: "idle",
  active: "done",
  needs_reauth: "wait",
} as const satisfies Record<AgentWorkspaceMcpServer["state"], StatusDotStatus>;

function ServerRow({
  server,
  cut = false,
  locked,
  busy,
  onToggle,
  onBlock,
  connection,
}: {
  readonly server: AgentWorkspaceMcpServer;
  /** The agent's own account went when its managing team changed. */
  readonly cut?: boolean | undefined;
  readonly locked: boolean;
  readonly busy: boolean;
  readonly connection: ReactNode;
  readonly onToggle: (next: boolean) => void;
  readonly onBlock: (tool: string, blocked: boolean) => void;
}) {
  const { t } = useI18n();
  const blocked = server.tools.filter((tool) => tool.agent_blocked).length;
  const caveat = server.unchecked
    ? t("workspaceMcp.unchecked.agent")
    : // The agent's own account brings its tools without the workspace's.
      server.agent_connection?.state === "active"
      ? null
      : server.state === "none"
        ? t("agentWorkspaceMcp.notConnected")
        : server.state === "needs_reauth"
          ? t("agentWorkspaceMcp.needsReauth")
          : null;
  return (
    <RowListItem>
      <RowLines>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Text as="span" weight="medium" className="wrap-anywhere">
            <Code size="inherit">{server.name}</Code>
          </Text>
          {server.unchecked ? (
            <StatusText status="wait">
              {t("workspaceMcp.unchecked.check")}
            </StatusText>
          ) : (
            <StatusText status={STATE_DOT[server.state]}>
              {t(`workspaceMcp.state.${server.state}`)}
            </StatusText>
          )}
          {cut ? <CutBadge /> : null}
        </div>
        <Text as="span" variant="meta" className="wrap-anywhere">
          {server.unchecked
            ? t("workspaceMcp.unchecked.toolsUnread")
            : t("workspaceMcp.tools", { count: String(server.tool_count) })}
          {blocked > 0
            ? ` · ${t("agentWorkspaceMcp.tools.blockedCount", { count: blocked })}`
            : ""}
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
