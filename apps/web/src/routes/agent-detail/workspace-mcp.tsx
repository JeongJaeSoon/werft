import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentWorkspaceMcpServer,
  AgentWorkspaceMcpServerList,
  PutAgentWorkspaceMcpServersResponse,
  PutAgentWorkspaceMcpToolsResponse,
  PutMcpToolPermissionsRequest,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  EmptyState,
  MoreLink,
  PageHeadPart,
  RowLines,
  RowLink,
  RowList,
  RowListItem,
  SettingsSection,
  StatusText,
  Switch,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useRole,
} from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import {
  McpServerMark,
  mcpServerTitle,
} from "../../components/mcp-server-mark.tsx";
import { mcpToolsUnreadSum } from "../../components/mcp-tool-changes.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { isMessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { MCP_STATE_DOT } from "../workspace-mcp-servers.tsx";
import { useAgentMcpConnected } from "./agent-mcp-connection.tsx";
import { CutBadge, useTeamCut } from "./team-review.tsx";
import {
  agentWorkspaceMcpKey,
  agentWorkspaceMcpQuery,
} from "./workspace-mcp-data.ts";

/** The servers as the agent uses them, and what its manager saves of them. */
export function useAgentMcp(agentId: string) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const servers = useQuery(agentWorkspaceMcpQuery(client, agentId));
  const keep = (next: AgentWorkspaceMcpServerList) =>
    cache.setQueryData<AgentWorkspaceMcpServerList>(
      agentWorkspaceMcpKey(client, agentId),
      next,
    );
  const refused = async (error: ApiError) => {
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
  const toggle = useMutation<
    PutAgentWorkspaceMcpServersResponse,
    ApiError,
    { readonly server: AgentWorkspaceMcpServer; readonly on: boolean }
  >({
    mutationFn: ({ server, on }) =>
      unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers", {
          params: { path: { id: agentId } },
          body: on
            ? { add_server_ids: [server.server_id] }
            : { remove_server_ids: [server.server_id] },
        }),
      ),
    onMutate: () => setOutcome(null),
    onSuccess: (answer) => {
      keep(answer.servers);
      setOutcome({ kind: "notice", text: t("agentWorkspaceMcp.saved") });
    },
    onError: refused,
  });
  useAgentMcpConnected(setOutcome);
  return { servers, outcome, setOutcome, keep, refused, toggle };
}

export type AgentMcp = ReturnType<typeof useAgentMcp>;

/** Saves the permissions of one server's tools for the agent. */
export function useAgentToolPermissions(
  agentId: string,
  serverId: string,
  { keep, refused, setOutcome }: AgentMcp,
) {
  const { client } = useWerft();
  return useMutation<
    PutAgentWorkspaceMcpToolsResponse,
    ApiError,
    PutMcpToolPermissionsRequest
  >({
    mutationFn: (body) =>
      unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools", {
          params: { path: { id: agentId, server_id: serverId } },
          body,
        }),
      ),
    onMutate: () => setOutcome(null),
    onSuccess: (answer) => keep(answer.servers),
    onError: refused,
  });
}

/** In place of the servers while they are read, or where they may not be. */
export function AgentMcpUnread({ servers }: Pick<AgentMcp, "servers">) {
  const { t } = useI18n();
  const role = useRole();
  if (!servers.isError) return <StatusScreen kind="loading" />;
  return isApiError(servers.error, "FORBIDDEN") ? (
    <Text variant="sub">{permissionReason(t, "agent.manage", role)}</Text>
  ) : (
    <LoadFailure error={servers.error} onRetry={() => void servers.refetch()} />
  );
}

/** The agent's own account once it has one: another never stands in for it. */
export const standingState = ({
  agent_connection: own,
  state,
}: AgentWorkspaceMcpServer) =>
  own && own.state !== "none" ? own.state : state;

/** Why the agent sees none of the server's tools now. */
export function noToolsText(
  t: Translate,
  server: AgentWorkspaceMcpServer,
): string | null {
  if (server.unchecked) return t("workspaceMcp.unchecked.agent");
  // The agent's own account brings its tools without the workspace's.
  if (server.agent_connection?.state === "active") return null;
  if (server.state === "none") return t("agentWorkspaceMcp.notConnected");
  return server.state === "needs_reauth"
    ? t("agentWorkspaceMcp.needsReauth")
    : null;
}

/** Counted as the account lists them; null where nobody has read them. */
function toolCount(server: AgentWorkspaceMcpServer): number | null {
  const own = server.agent_connection;
  if (own && own.state !== "none") {
    if (own.state !== "active") return 0;
    // An older server does not say.
    return own.tool_count === undefined
      ? server.tool_count || null
      : own.tool_count;
  }
  return (
    server.tool_count -
    server.tools.filter((tool) => tool.unavailable && !tool.agent_account_only)
      .length
  );
}

/** The switch that gives the agent the server, or takes it away. */
export function ServerSwitch({
  server,
  toggle,
  className,
}: {
  readonly server: AgentWorkspaceMcpServer;
  readonly toggle: AgentMcp["toggle"];
  readonly className?: string;
}) {
  const { t } = useI18n();
  const manages = useManagesAgent();
  const { isPending, variables } = toggle;
  return (
    <Switch
      aria-label={t("agentWorkspaceMcp.toggle", {
        name: mcpServerTitle(server),
      })}
      // A press shows at once; refused, it goes back.
      checked={
        isPending && variables.server.server_id === server.server_id
          ? variables.on
          : server.on
      }
      disabled={!manages}
      aria-disabled={isPending || undefined}
      onCheckedChange={(on) => {
        if (!isPending) toggle.mutate({ server, on });
      }}
      className={className}
    />
  );
}

export function AgentWorkspaceMcp({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const managesWorkspace = useHasPermission("workspace.manage");
  const mcp = useAgentMcp(agentId);
  const cut = useTeamCut(agentId);
  const title = t("workspaceMcp.column.server");
  const items = mcp.servers.data?.items;
  if (items === undefined)
    return (
      <SettingsSection title={title}>
        <AgentMcpUnread servers={mcp.servers} />
      </SettingsSection>
    );
  return (
    <SettingsSection title={title}>
      <PageHeadPart at="description">
        {t("agentWorkspaceMcp.description")}{" "}
        {managesWorkspace ? (
          <MoreLink asChild>
            <Link to="/settings/workspace/mcp-servers">
              {t("agentWorkspaceMcp.settings")}
            </Link>
          </MoreLink>
        ) : null}
      </PageHeadPart>
      <OutcomeLine outcome={mcp.outcome} live />
      {items.length === 0 ? (
        <EmptyState framed size="sm" title={t("agentWorkspaceMcp.empty")} />
      ) : (
        <RowList variant="joined" aria-label={title}>
          {items.map((server) => (
            <ServerRow
              key={server.server_id}
              agentId={agentId}
              server={server}
              // The agent's own account went when its managing team changed.
              cut={
                server.agent_connection?.state === "none" &&
                cut?.mcp_servers.some(
                  (one) => one.server_id === server.server_id,
                )
              }
              toggle={mcp.toggle}
            />
          ))}
        </RowList>
      )}
    </SettingsSection>
  );
}

function ServerRow({
  agentId,
  server,
  cut = false,
  toggle,
}: {
  readonly agentId: string;
  readonly server: AgentWorkspaceMcpServer;
  readonly cut?: boolean | undefined;
  readonly toggle: AgentMcp["toggle"];
}) {
  const { t } = useI18n();
  const changed = mcpToolsUnreadSum(t, server.agent_connection?.tools_unread);
  const stands = standingState(server);
  const count = toolCount(server);
  const own = server.tools.filter(
    (tool) => tool.permission !== tool.workspace_permission,
  ).length;
  const facts =
    noToolsText(t, server) ??
    (count === null
      ? t("workspaceMcp.unchecked.toolsUnread")
      : [
          t("workspaceMcp.tools", { count: String(count) }),
          own > 0
            ? t("agentWorkspaceMcp.tools.own", { count: String(own) })
            : null,
        ]
          .filter(Boolean)
          .join(" · "));
  return (
    <RowListItem opens className="flex-nowrap">
      <McpServerMark id={server.server_id} server={server} />
      <RowLines>
        <span className="flex min-w-0 items-center gap-2">
          <RowLink inset>
            <Link
              to="/agents/$id"
              params={{ id: agentId }}
              search={{ tab: "mcp", server: server.name }}
              className="min-w-0 truncate font-medium text-control text-foreground leading-5"
            >
              {mcpServerTitle(server)}
            </Link>
          </RowLink>
          {cut ? <CutBadge /> : null}
          {changed ? <Badge variant="blue">{changed}</Badge> : null}
          {server.on && server.session_left_out ? (
            <Badge variant="amber">{t("workspaceMcp.leftOut.short")}</Badge>
          ) : null}
        </span>
        <span
          data-slot="server-facts"
          className="flex min-w-0 items-center gap-2 text-description text-muted-foreground leading-5!"
        >
          <StatusText
            status={server.unchecked ? "wait" : MCP_STATE_DOT[stands]}
          >
            {t(
              server.unchecked
                ? "workspaceMcp.unchecked.check"
                : `workspaceMcp.state.${stands}`,
            )}
          </StatusText>
          <span className="min-w-0 truncate">{facts}</span>
        </span>
      </RowLines>
      <ServerSwitch
        server={server}
        toggle={toggle}
        className="relative z-1 flex-none"
      />
      <ChevronRight
        aria-hidden="true"
        className="size-4 flex-none text-subtle-foreground max-md:-mr-1"
      />
    </RowListItem>
  );
}
