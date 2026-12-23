import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  AgentMcpConnection,
  AgentWorkspaceMcpServer,
  AgentWorkspaceMcpServerList,
  PutAgentWorkspaceMcpServersResponse,
  PutAgentWorkspaceMcpToolsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  ConfirmDialog,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Section,
  Switch,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { permissionReason, refusalText, useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { isMessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { useLeave } from "../../services.tsx";
import { FormDialog } from "../settings-entries.tsx";
import {
  MCP_LEFT_OUT_MESSAGE,
  MCP_STATE_BADGE,
  markMcpSignIn,
  TokenInput,
} from "../workspace-mcp-servers.tsx";
import { AgentWorkspaceMcpTools } from "./workspace-mcp-tools.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The server the OAuth callback page just connected the agent to. */
    readonly agentMcpConnected?: string;
  }
}

/** The words for a refused write: the agent's reason, the workspace's, then the role. */
function agentMcpRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
): string {
  for (const prefix of ["agentWorkspaceMcp", "workspaceMcp"]) {
    const key = `${prefix}.error.${String(reasonCode(error))}`;
    if (isMessageKey(key)) return t(key);
  }
  return refusalText(t, error, "agent.manage", role);
}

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
  const navigate = useNavigate();
  // Read from the history entry, as the workspace's list does: on its way in
  // from the callback the tab may mount twice.
  const connected = useLocation({
    select: (location) => location.state.agentMcpConnected,
  });
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (connected === undefined || told.current === connected) return;
    told.current = connected;
    onOutcome({
      kind: "notice",
      text: t("agentMcpConnection.connected", { name: connected }),
    });
    void navigate({
      to: ".",
      replace: true,
      state: ({ agentMcpConnected: _, ...rest }) => rest,
    });
  }, [connected, navigate, onOutcome, t]);
  const refuse = async (error: ApiError) => {
    onOutcome({ kind: "error", text: agentMcpRefusal(t, error, role) });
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
  readonly onToggle: (next: boolean) => void;
  readonly onBlock: (blocked: readonly string[]) => void;
  readonly connection: ReactNode;
}) {
  const { t } = useI18n();
  const caveat =
    server.state === "none"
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
          <Badge variant={MCP_STATE_BADGE[server.state]}>
            {t(`workspaceMcp.state.${server.state}`)}
          </Badge>
        </div>
        <Text as="span" variant="meta" className="wrap-anywhere">
          {t("workspaceMcp.tools", { count: String(server.tool_count) })}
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
        <AgentWorkspaceMcpTools
          server={server}
          locked={locked}
          busy={busy}
          onBlock={onBlock}
        />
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

/**
 * The agent's own connection to the server: a token or a sign-in of its own,
 * apart from the workspace's. Nothing calls with it yet.
 */
function AgentConnection({
  agentId,
  server,
  connection,
  manages,
  onOutcome,
}: {
  readonly agentId: string;
  readonly server: AgentWorkspaceMcpServer;
  readonly connection: AgentMcpConnection;
  readonly manages: boolean;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const [held, leaveFor] = useLeave();
  const [dialog, setDialog] = useState<"none" | "token" | "disconnect">("none");
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const name = server.name;
  const path = { id: agentId, server_id: server.server_id };
  const close = () => setDialog("none");
  const show = (servers: AgentWorkspaceMcpServerList) =>
    cache.setQueryData<AgentWorkspaceMcpServerList>(
      agentWorkspaceMcpKey(client, agentId),
      servers,
    );
  const refused = (error: ApiError) =>
    onOutcome({ kind: "error", text: agentMcpRefusal(t, error, role) });

  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const answer = await unwrap(
          client.POST(
            "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/start",
            { params: { path } },
          ),
        );
        markMcpSignIn(server.server_id, { kind: "agent", id: agentId });
        return answer.authorization_url;
      }),
    onError: refused,
  });
  const token = useMutation<
    AgentWorkspaceMcpServerList,
    ApiError,
    { readonly token: string }
  >({
    // The variables hold the token; keep them nowhere once the write ends.
    gcTime: 0,
    mutationFn: async (body) =>
      (
        await unwrap(
          client.PUT(
            "/v1/agents/{id}/mcp/workspace-servers/{server_id}/token",
            { params: { path }, body: { token: body.token } },
          ),
        )
      ).servers,
    onSuccess: (servers) => {
      show(servers);
      close();
      onOutcome({
        kind: "notice",
        text: t("agentMcpConnection.tokenSaved", { name }),
      });
    },
    onError: (error) => setTokenError(agentMcpRefusal(t, error, role)),
  });
  const disconnect = useMutation<
    { servers: AgentWorkspaceMcpServerList; revoked: boolean | null },
    ApiError
  >({
    mutationFn: () =>
      unwrap(
        client.POST(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/disconnect",
          { params: { path } },
        ),
      ),
    onSuccess: (answer) => {
      show(answer.servers);
      close();
      onOutcome({
        kind: "notice",
        text: t(
          answer.revoked === false
            ? "agentMcpConnection.disconnectedNotRevoked"
            : "agentMcpConnection.disconnected",
          { name },
        ),
      });
    },
    onError: (error) => {
      close();
      refused(error);
    },
  });
  // `held`: another start is on its way out; a second would replace its flow.
  const busy =
    held || start.isPending || token.isPending || disconnect.isPending;
  const oauth = connection.auth_kind === "oauth";
  const bearer = connection.auth_kind === "bearer";
  if (!oauth && !bearer) return null;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Text as="span" variant="meta">
          {t("agentMcpConnection.title")}
        </Text>
        <Badge variant={MCP_STATE_BADGE[connection.state]}>
          {t(`workspaceMcp.state.${connection.state}`)}
        </Badge>
        {connection.connected_by ? (
          <Text as="span" variant="meta" className="wrap-anywhere">
            {t("agentMcpConnection.connectedBy", {
              name: connection.connected_by.display_name,
            })}
          </Text>
        ) : null}
      </div>
      <Text as="span" variant="meta">
        {t("agentMcpConnection.unused")}
      </Text>
      {manages ? (
        <div className="flex flex-wrap gap-1">
          {oauth ? (
            <RowAction
              disabled={busy}
              aria-label={t(
                connection.state === "none"
                  ? "agentMcpConnection.connectFor"
                  : "agentMcpConnection.reconnectFor",
                { name },
              )}
              onClick={() => {
                onOutcome(null);
                start.mutate(undefined);
              }}
            >
              {start.isPending || held
                ? t("workspaceMcp.connecting")
                : t(
                    connection.state === "none"
                      ? "agentMcpConnection.connect"
                      : "agentMcpConnection.reconnect",
                  )}
            </RowAction>
          ) : (
            <RowAction
              disabled={busy}
              aria-label={t("agentMcpConnection.tokenFor", { name })}
              onClick={(event) => {
                setOpener(event.currentTarget);
                setTokenError(null);
                setDialog("token");
              }}
            >
              {t("agentMcpConnection.token")}
            </RowAction>
          )}
          {connection.state !== "none" ? (
            <RowAction
              variant="danger"
              disabled={busy}
              aria-label={t("agentMcpConnection.disconnectFor", { name })}
              onClick={() => setDialog("disconnect")}
            >
              {t("agentMcpConnection.disconnect")}
            </RowAction>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={dialog === "disconnect"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("agentMcpConnection.disconnectTitle", { name })}
        consequence={t("agentMcpConnection.disconnectConsequence")}
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("agentMcpConnection.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          onOutcome(null);
          disconnect.mutate(undefined);
        }}
      />
      <FormDialog
        open={dialog === "token"}
        onOpenChange={(open) => {
          setTokenError(null);
          if (!open) close();
        }}
        pending={token.isPending}
        opener={opener}
        title={t("agentMcpConnection.tokenTitle", { name })}
        description={t("agentMcpConnection.tokenBody")}
        error={tokenError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setTokenError(null);
          onOutcome(null);
          token.mutate(
            { token: String(form.get("token")) },
            // Detach the observer so the settled write and its token go now.
            { onSettled: () => token.reset() },
          );
        }}
      >
        <TokenInput
          label={t("workspaceMcp.register.token")}
          name="token"
          hint={t("workspaceMcp.register.tokenHint")}
        />
      </FormDialog>
    </div>
  );
}
