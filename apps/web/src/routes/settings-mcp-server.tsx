import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { PutWorkspaceMcpToolsRequest } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Code,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  EmptyState,
  formatTimestamp,
  KeyValueList,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowAction,
  SettingRow,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { type MouseEvent, type ReactNode, useState } from "react";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { losingText, UsingAgentsSection } from "../components/using-agents.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { markMcpSignIn } from "./mcp-sign-in-mark.ts";
import { ConnectImported, uncheckedState } from "./workspace-mcp-connect.tsx";
import {
  authName,
  CONNECTION_KINDS,
  CONNECTION_LAYERS,
  LAYER_NAMES,
  type ListedMcpServer,
  layersText,
  MCP_LEFT_OUT_MESSAGE,
  MCP_STATE_BADGE,
  ReplaceToken,
  SetClient,
  TakenBoxes,
  useServerWrite,
  workspaceMcpRefusal,
  workspaceMcpServersQuery,
} from "./workspace-mcp-servers.tsx";
import { WorkspaceMcpTools } from "./workspace-mcp-tools.tsx";

const LIST = "/settings/workspace/mcp-servers";

export function McpServerScreen() {
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="forbidden" />;
  return <ServerPage />;
}

function ServerPage() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { serverId } = useParams({
    from: "/authed/settings/workspace/mcp-servers/$serverId",
  });
  const servers = useQuery(workspaceMcpServersQuery(client));
  const server = servers.data?.items.find((item) => item.id === serverId);
  const breadcrumb = (
    <PageBreadcrumb label={t("shell.breadcrumb")}>
      <PageBreadcrumbLink asChild>
        <Link to={LIST} activeOptions={{ exact: true }}>
          {t("settings.mcp.title")}
        </Link>
      </PageBreadcrumbLink>
    </PageBreadcrumb>
  );
  if (server === undefined)
    return (
      <Page title={t("settings.mcp.title")} breadcrumb={breadcrumb}>
        {servers.isPending ? (
          <Skeleton width="60%" label={t("status.loading.title")} />
        ) : servers.isError ? (
          <LoadFailure
            error={servers.error}
            onRetry={() => void servers.refetch()}
          />
        ) : (
          <EmptyState framed title={t("workspaceMcp.notFound")} />
        )}
      </Page>
    );
  return (
    <Page title={server.name} breadcrumb={breadcrumb}>
      {/* Keyed so a move to another server starts its drafts and notices afresh. */}
      <Server key={server.id} server={server} />
    </Page>
  );
}

type Dialog =
  | "disconnect"
  | "delete"
  | "token"
  | "client"
  | "accepted"
  | "layers";

function Server({ server }: { readonly server: ListedMcpServer }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const role = useRole();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [rulesOutcome, setRulesOutcome] = useState<Outcome | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const close = () => setDialog(null);
  const refused = (text: string) => setOutcome({ kind: "error", text });
  const opens = (kind: Dialog) => (event: MouseEvent<HTMLButtonElement>) => {
    setOpener(event.currentTarget);
    setDialog(kind);
  };

  const { name, connection } = server;
  const unchecked = server.unchecked === true;
  const oauth = server.auth_kind === "oauth";
  const noCredential = server.auth_kind === "none";
  const supported = oauth || noCredential || server.auth_kind === "bearer";
  // An API from before the field: the server takes its own kind alone.
  const accepted = server.accepted_auth_kinds ?? [server.auth_kind];
  const takesOauth = accepted.includes("oauth");
  const takesBearer = accepted.includes("bearer");
  const manualClient = server.oauth?.client_registration === "manual";
  // An API from before the field sends none, and takes the workspace's.
  const layers = server.connection_layers;
  const workspaceOn = layers?.includes("workspace") ?? true;
  const needsClient =
    takesOauth &&
    server.oauth?.dcr_supported === false &&
    !server.oauth.client_id;

  const setsClient =
    takesOauth && (manualClient || server.oauth?.dcr_supported === false);

  const [held, leaveFor] = useLeave();
  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/workspace/mcp-servers/{id}/oauth/start", {
            params: { path: { id: server.id } },
          }),
        );
        markMcpSignIn(server.id, null);
        return authorization_url;
      }),
    onError: (error) => refused(workspaceMcpRefusal(t, error, role)),
  });
  const refresh = useServerWrite(
    (client) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/tools/refresh", {
          params: { path: { id: server.id } },
        }),
      ),
    {
      onDone: (answer) =>
        setOutcome({
          kind: "notice",
          text: t("workspaceMcp.refreshed", {
            name,
            count: String(answer.tools.length),
          }),
        }),
      onRefused: refused,
    },
  );
  const disconnect = useServerWrite(
    (client) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/disconnect", {
          params: { path: { id: server.id } },
        }),
      ),
    {
      onDone: (answer) => {
        close();
        setOutcome({
          kind: "notice",
          text: t(
            answer.revoked === false
              ? "workspaceMcp.disconnectedNotRevoked"
              : "workspaceMcp.disconnected",
            { name },
          ),
        });
      },
      onRefused: (text) => {
        close();
        refused(text);
      },
    },
  );
  const remove = useServerWrite(
    (client) =>
      unwrap(
        client.DELETE("/v1/workspace/mcp-servers/{id}", {
          params: { path: { id: server.id } },
        }),
      ),
    {
      // This page goes with its server; the list says it was deleted.
      onDone: () =>
        void navigate({
          to: LIST,
          replace: true,
          state: (previous) => ({ ...previous, workspaceMcpDeleted: name }),
        }),
      onRefused: (text) => {
        close();
        refused(text);
      },
    },
  );
  const rules = useServerWrite(
    (client, body: PutWorkspaceMcpToolsRequest) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/tools", {
          params: { path: { id: server.id } },
          body,
        }),
      ),
    {
      onDone: (answer) =>
        setRulesOutcome({
          kind: "notice",
          text: t(
            answer.receipt_id === null
              ? "workspaceMcp.toolRules.unchanged"
              : "workspaceMcp.toolRules.saved",
            { name },
          ),
        }),
      onRefused: (text) => setRulesOutcome({ kind: "error", text }),
    },
  );
  // `held`: another start is on its way out; a second would replace its flow.
  const busy =
    held ||
    start.isPending ||
    refresh.isPending ||
    rules.isPending ||
    disconnect.isPending ||
    remove.isPending;
  const signIn = () => {
    setOutcome(null);
    start.mutate(undefined);
  };

  const person =
    connection.connected_by?.display_name ?? t("workspaceMcp.actingAs.unknown");
  const connected = connection.state !== "none";
  const agentsOf = (said: "losing" | "affected") =>
    server.agents ? (
      <span className="mt-2 block wrap-anywhere">
        {losingText(t, server.agents, said)}
      </span>
    ) : null;

  return (
    <>
      <OutcomeLine outcome={outcome} live />
      <SettingsSection
        title={t("workspaceMcp.connection")}
        badge={
          <Badge
            variant={unchecked ? "amber" : MCP_STATE_BADGE[connection.state]}
          >
            {t(
              unchecked
                ? uncheckedState(server)
                : `workspaceMcp.state.${connection.state}`,
            )}
          </Badge>
        }
        rows={
          <>
            <SettingRow
              title={t("workspaceMcp.register.url")}
              description={<Code className="wrap-anywhere">{server.url}</Code>}
            />
            <SettingRow
              title={t("workspaceMcp.column.auth")}
              description={authName(t, server.auth_kind)}
              actions={
                unchecked ? (
                  supported ? (
                    <ConnectImported server={server} onOutcome={setOutcome} />
                  ) : null
                ) : supported && workspaceOn && !noCredential ? (
                  <>
                    {oauth ? (
                      <RowAction
                        disabled={busy || needsClient}
                        aria-label={t(
                          connected
                            ? "workspaceMcp.reconnectFor"
                            : "workspaceMcp.connectFor",
                          { name },
                        )}
                        onClick={signIn}
                      >
                        {t(
                          start.isPending
                            ? "workspaceMcp.connecting"
                            : connected
                              ? "workspaceMcp.reconnect"
                              : "workspaceMcp.connect",
                        )}
                      </RowAction>
                    ) : (
                      <RowAction
                        disabled={busy}
                        aria-label={t("workspaceMcp.replaceTokenFor", { name })}
                        onClick={opens("token")}
                      >
                        {t("workspaceMcp.replaceToken")}
                      </RowAction>
                    )}
                    {oauth && takesBearer ? (
                      <RowAction
                        disabled={busy}
                        aria-label={t("workspaceMcp.useTokenFor", { name })}
                        onClick={opens("token")}
                      >
                        {t("workspaceMcp.useToken")}
                      </RowAction>
                    ) : null}
                    {!oauth && takesOauth ? (
                      <RowAction
                        disabled={busy || needsClient}
                        aria-label={t("workspaceMcp.useOauthFor", { name })}
                        onClick={signIn}
                      >
                        {t(
                          start.isPending
                            ? "workspaceMcp.connecting"
                            : "workspaceMcp.useOauth",
                        )}
                      </RowAction>
                    ) : null}
                  </>
                ) : null
              }
            />
            <SettingRow
              title={t("workspaceMcp.toolNames")}
              description={<Code>{`mcp__${name}__*`}</Code>}
              meta={
                <Text as="span" variant="meta" className="wrap-anywhere">
                  {[
                    unchecked
                      ? t("workspaceMcp.unchecked.toolsUnread")
                      : t("workspaceMcp.tools", {
                          count: String(server.tools.length),
                        }),
                    server.tools_skipped > 0
                      ? t("workspaceMcp.toolsSkipped", {
                          count: String(server.tools_skipped),
                        })
                      : null,
                    server.tools_read_at
                      ? t("workspaceMcp.toolsReadAt", {
                          at: formatTimestamp(server.tools_read_at, locale),
                        })
                      : null,
                  ]
                    .filter((part) => part !== null)
                    .join(" · ")}
                </Text>
              }
            />
          </>
        }
      >
        {unchecked ? (
          <Text variant="sub">{t("workspaceMcp.unchecked.notice")}</Text>
        ) : (
          <Notices
            server={server}
            supported={supported}
            workspaceOn={workspaceOn}
            needsClient={needsClient}
            manualClient={manualClient}
          />
        )}
      </SettingsSection>
      {supported && connected ? (
        <SettingsSection
          title={t(
            noCredential
              ? "workspaceMcp.actingAs.noneTitle"
              : "workspaceMcp.actingAs.title",
          )}
          description={t(
            oauth
              ? "workspaceMcp.actingAs.oauth"
              : noCredential
                ? "workspaceMcp.actingAs.none"
                : "workspaceMcp.actingAs.bearer",
            { name: person },
          )}
          box
        >
          <KeyValueList
            variant="grid"
            stack="sm"
            items={[
              ...(noCredential
                ? []
                : [{ label: t("workspaceMcp.connectedBy"), value: person }]),
              ...(connection.connected_at
                ? [
                    {
                      label: t("workspaceMcp.connectedAt"),
                      value: formatTimestamp(connection.connected_at, locale),
                    },
                  ]
                : []),
              ...(noCredential
                ? []
                : [
                    oauth
                      ? {
                          label: t("workspaceMcp.grantedScope"),
                          value: connection.granted_scope ? (
                            <Code className="wrap-anywhere">
                              {connection.granted_scope}
                            </Code>
                          ) : (
                            t("workspaceMcp.grantedScopeNone")
                          ),
                        }
                      : {
                          label: t("workspaceMcp.lastFour"),
                          value: <Code>{server.bearer?.last4 ?? "—"}</Code>,
                        },
                  ]),
            ]}
          />
        </SettingsSection>
      ) : null}
      <UsingAgentsSection agents={server.agents} />
      {supported && !noCredential && (!unchecked || setsClient) ? (
        <SettingsSection
          title={t("workspaceMcp.how")}
          rows={
            <>
              {unchecked ? null : (
                <SettingRow
                  title={t("workspaceMcp.accepted")}
                  description={accepted
                    .map((kind) => authName(t, kind))
                    .join(" · ")}
                  actions={
                    <RowAction
                      disabled={busy}
                      aria-label={t("workspaceMcp.acceptedFor", { name })}
                      onClick={opens("accepted")}
                    >
                      {t("workspaceMcp.change")}
                    </RowAction>
                  }
                />
              )}
              {setsClient ? (
                <SettingRow
                  title={t("workspaceMcp.clientTitle", { name })}
                  description={
                    server.oauth?.client_id ? (
                      <Code className="wrap-anywhere">
                        {server.oauth.client_id}
                      </Code>
                    ) : null
                  }
                  actions={
                    <RowAction
                      disabled={busy}
                      aria-label={t("workspaceMcp.clientFor", { name })}
                      onClick={opens("client")}
                    >
                      {t("workspaceMcp.client")}
                    </RowAction>
                  }
                />
              ) : null}
              {layers && !unchecked ? (
                <SettingRow
                  title={t("workspaceMcp.layers")}
                  description={layersText(t, layers)}
                  actions={
                    <RowAction
                      disabled={busy}
                      aria-label={t("workspaceMcp.layersFor", { name })}
                      onClick={opens("layers")}
                    >
                      {t("workspaceMcp.change")}
                    </RowAction>
                  }
                />
              ) : null}
            </>
          }
        />
      ) : null}
      {supported && !unchecked ? (
        <WorkspaceMcpTools
          server={server}
          busy={busy}
          actions={
            connection.state === "active" ? (
              <RowAction
                disabled={busy}
                aria-label={t("workspaceMcp.refreshFor", { name })}
                onClick={() => {
                  setOutcome(null);
                  refresh.mutate(undefined);
                }}
              >
                {t("workspaceMcp.refresh")}
              </RowAction>
            ) : null
          }
          outcome={<OutcomeLine outcome={rulesOutcome} live />}
          onSave={(body, reset) => {
            setOutcome(null);
            setRulesOutcome(null);
            rules.mutate(body, {
              onSuccess: reset,
              onError: (error) => {
                if (isApiError(error, "VERSION_MISMATCH")) reset();
              },
            });
          }}
        />
      ) : null}
      <DangerZone title={t("workspace.danger")}>
        {supported && connected && !noCredential ? (
          <DangerZoneRow
            title={t("workspaceMcp.disconnectTitle", { name })}
            actionName={t("workspaceMcp.disconnectFor", { name })}
            description={t(
              oauth
                ? "workspaceMcp.disconnectConsequence"
                : "workspaceMcp.disconnectTokenConsequence",
            )}
            actionLabel={t("workspaceMcp.disconnect")}
            disabled={busy}
            onAction={() => setDialog("disconnect")}
          />
        ) : null}
        <DangerZoneRow
          title={t("workspaceMcp.deleteTitle", { name })}
          actionName={t("workspaceMcp.deleteFor", { name })}
          description={t("workspaceMcp.deleteConsequence")}
          actionLabel={t("workspaceMcp.delete")}
          disabled={busy}
          onAction={() => setDialog("delete")}
        />
      </DangerZone>
      <ConfirmDialog
        open={dialog === "disconnect"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("workspaceMcp.disconnectTitle", { name })}
        consequence={
          <>
            {t(
              oauth
                ? "workspaceMcp.disconnectConsequence"
                : "workspaceMcp.disconnectTokenConsequence",
            )}
            {agentsOf("affected")}
          </>
        }
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("workspaceMcp.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          setOutcome(null);
          disconnect.mutate(undefined);
        }}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("workspaceMcp.deleteTitle", { name })}
        consequence={
          <>
            {t("workspaceMcp.deleteConsequence")}
            {agentsOf("losing")}
          </>
        }
        tone="danger"
        busy={remove.isPending}
        confirmLabel={t("workspaceMcp.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          setOutcome(null);
          remove.mutate(undefined);
        }}
      />
      <ReplaceToken
        server={dialog === "token" ? server : null}
        onClose={close}
        onOutcome={setOutcome}
        opener={opener}
      />
      <SetClient
        server={dialog === "client" ? server : null}
        onClose={close}
        onOutcome={setOutcome}
        opener={opener}
      />
      <TakenBoxes
        of="accepted"
        open={dialog === "accepted"}
        name={name}
        values={CONNECTION_KINDS}
        taken={accepted}
        label={(kind) => authName(t, kind)}
        put={(client, chosen, read, acknowledge) =>
          unwrap(
            client.PUT("/v1/workspace/mcp-servers/{id}/accepted-auth-kinds", {
              params: { path: { id: server.id } },
              body: {
                accepted_auth_kinds: chosen,
                expected_accepted_auth_kinds: read,
                ...acknowledge,
              },
            }),
          )
        }
        onClose={close}
        onOutcome={setOutcome}
        opener={opener}
      />
      {layers ? (
        <TakenBoxes
          of="layers"
          open={dialog === "layers"}
          name={name}
          values={CONNECTION_LAYERS}
          taken={layers}
          label={(layer) => t(LAYER_NAMES[layer])}
          put={(client, chosen, read, acknowledge) =>
            unwrap(
              client.PUT("/v1/workspace/mcp-servers/{id}/connection-layers", {
                params: { path: { id: server.id } },
                body: {
                  connection_layers: chosen,
                  expected_connection_layers: read,
                  ...acknowledge,
                },
              }),
            )
          }
          onClose={close}
          onOutcome={setOutcome}
          opener={opener}
        />
      ) : null}
    </>
  );
}

/** What stops the server, or is worth knowing before it is connected. */
function Notices({
  server,
  supported,
  workspaceOn,
  needsClient,
  manualClient,
}: {
  readonly server: ListedMcpServer;
  readonly supported: boolean;
  readonly workspaceOn: boolean;
  readonly needsClient: boolean;
  readonly manualClient: boolean;
}) {
  const { t } = useI18n();
  const { connection } = server;
  const reauth =
    connection.state === "needs_reauth" && connection.reauth_reason !== null
      ? connection.reauth_reason === "invalid_client" && manualClient
        ? t("workspaceMcp.reauth.invalid_client_manual")
        : t(`workspaceMcp.reauth.${connection.reauth_reason}`)
      : null;
  return (
    <>
      {server.session_left_out ? (
        <ServerAlert tone="amber">
          {t(MCP_LEFT_OUT_MESSAGE[server.session_left_out])}
        </ServerAlert>
      ) : null}
      {reauth ? <ServerAlert tone="amber">{reauth}</ServerAlert> : null}
      {supported ? null : (
        <ServerAlert tone="amber">
          {t("workspaceMcp.auth.unsupportedNotice", { kind: server.auth_kind })}
        </ServerAlert>
      )}
      {workspaceOn ? null : (
        <Text variant="sub">{t("workspaceMcp.error.layer_off")}</Text>
      )}
      {needsClient ? (
        <ServerAlert tone="blue">
          {t("workspaceMcp.register.foundManual")}
        </ServerAlert>
      ) : null}
      {workspaceOn &&
      server.auth_kind === "oauth" &&
      connection.state === "none" ? (
        <ServerAlert tone="blue">
          {t("workspaceMcp.identityNotice")}
        </ServerAlert>
      ) : null}
    </>
  );
}

function ServerAlert({
  tone,
  children,
}: {
  readonly tone: "amber" | "blue";
  readonly children: ReactNode;
}) {
  return (
    <Alert variant={tone}>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
