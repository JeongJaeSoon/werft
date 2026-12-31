import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Code,
  DangerZoneRow,
  EmptyState,
  formatTimestamp,
  KeyValueList,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  PageHeadPart,
  RowAction,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { type MouseEvent, type ReactNode, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { AddressWords } from "../components/address-code.tsx";
import {
  ConnectionPage,
  ConnectionParts,
} from "../components/connection-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  isGoogleDrive,
  mcpServerTitle,
} from "../components/mcp-server-mark.tsx";
import { OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { UsingAgentsSection } from "../components/using-agents.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { GoogleDriveServer } from "./google-drive-server.tsx";
import {
  RemovalDialogs,
  ServerAlert,
  ServerToolChanges,
  ServerToolRules,
  StoppedNotices,
  useMcpServerActions,
} from "./mcp-server-actions.tsx";
import { ConnectImported, uncheckedState } from "./workspace-mcp-connect.tsx";
import {
  authName,
  CONNECTION_KINDS,
  LayerBoxes,
  type ListedMcpServer,
  layersText,
  MCP_STATE_DOT,
  ReplaceToken,
  SetClient,
  TakenBoxes,
  workspaceMcpServersQuery,
} from "./workspace-mcp-servers.tsx";
import { toolsCountText } from "./workspace-mcp-tools.tsx";

const LIST = "/settings/workspace/mcp-servers";

export function McpServerScreen() {
  const { serverId } = useParams({
    from: "/authed/settings/workspace/mcp-servers/$serverId",
  });
  return (
    <McpServerPage serverId={serverId}>
      {(server) =>
        // Imported and not yet checked, it is connected as any other is.
        isGoogleDrive(server) && !server.unchecked ? (
          <GoogleDriveServer key={server.id} server={server} />
        ) : (
          <Server key={server.id} server={server} />
        )
      }
    </McpServerPage>
  );
}

/**
 * A page about one registered server, or why there is none to show. `under`
 * is a page of its own below the server's. The content is keyed by its caller,
 * so a move to another server starts its drafts and notices afresh.
 */
export function McpServerPage({
  serverId,
  under,
  children,
}: {
  readonly serverId: string;
  readonly under?: { readonly title: string; readonly description: string };
  readonly children: (server: ListedMcpServer) => ReactNode;
}) {
  const manages = useHasPermission("workspace.manage");
  const { t } = useI18n();
  const { client } = useWerft();
  const servers = useQuery({
    ...workspaceMcpServersQuery(client),
    enabled: manages,
  });
  if (!manages) return <StatusScreen kind="forbidden" />;
  const server = servers.data?.items.find((item) => item.id === serverId);
  const breadcrumb = (
    <PageBreadcrumb label={t("shell.breadcrumb")}>
      <PageBreadcrumbLink asChild>
        <Link to={LIST} activeOptions={{ exact: true }}>
          {t("menu.mcp")}
        </Link>
      </PageBreadcrumbLink>
      {server !== undefined && under !== undefined ? (
        <PageBreadcrumbLink asChild>
          <Link
            to="/settings/workspace/mcp-servers/$serverId"
            params={{ serverId }}
            activeOptions={{ exact: true }}
          >
            {mcpServerTitle(server)}
          </Link>
        </PageBreadcrumbLink>
      ) : null}
    </PageBreadcrumb>
  );
  if (server === undefined)
    return (
      <Page title={t("menu.mcp")} breadcrumb={breadcrumb}>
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
    <Page
      title={under?.title ?? mcpServerTitle(server)}
      description={
        under?.description ??
        (isGoogleDrive(server) ? t("drive.about") : undefined)
      }
      breadcrumb={breadcrumb}
    >
      {children(server)}
    </Page>
  );
}

type Dialog = "token" | "client" | "accepted" | "layers";

function Server({ server }: { readonly server: ListedMcpServer }) {
  const { t, locale } = useI18n();
  const actions = useMcpServerActions(server);
  const { outcome, setOutcome, busy, signIn } = actions;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const close = () => setDialog(null);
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

  const person =
    connection.connected_by?.display_name ?? t("workspaceMcp.actingAs.unknown");
  const connected = connection.state !== "none";
  const disconnects = t(
    oauth
      ? "workspaceMcp.disconnectConsequence"
      : "workspaceMcp.disconnectTokenConsequence",
  );

  // What was filled in to connect it, out of the way once it is connected.
  const settled =
    supported &&
    !unchecked &&
    !needsClient &&
    (!workspaceOn || connection.state === "active");
  const setup = (
    <>
      <SettingsSection
        titleAs="h3"
        title={t("workspaceMcp.connection")}
        rows={
          <>
            <SettingRow
              title={t("workspaceMcp.register.url")}
              description={
                <Code className="wrap-anywhere">
                  <AddressWords address={server.url} />
                </Code>
              }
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
                        busy={actions.leaving && t("workspaceMcp.connecting")}
                        onClick={signIn}
                      >
                        {t(
                          connected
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
                        busy={actions.leaving && t("workspaceMcp.connecting")}
                        onClick={signIn}
                      >
                        {t("workspaceMcp.useOauth")}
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
                      : toolsCountText(t, server.tools),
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
      />
      {supported && !noCredential && (!unchecked || setsClient) ? (
        <SettingsSection
          titleAs="h3"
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
    </>
  );

  return (
    <>
      <PageHeadPart at="aside">
        <StatusText
          status={unchecked ? "wait" : MCP_STATE_DOT[connection.state]}
        >
          {t(
            unchecked
              ? uncheckedState(server)
              : `workspaceMcp.state.${connection.state}`,
          )}
        </StatusText>
      </PageHeadPart>
      <ConnectionPage
        status={
          <div className="flex flex-col gap-3 empty:hidden">
            <OutcomeLine outcome={outcome} live />
            {unchecked ? (
              <Text variant="sub">{t("workspaceMcp.unchecked.notice")}</Text>
            ) : (
              <>
                <StoppedNotices server={server} manualClient={manualClient} />
                {supported ? null : (
                  <ServerAlert tone="amber">
                    {t("workspaceMcp.auth.unsupportedNotice", {
                      kind: server.auth_kind,
                    })}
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
                {workspaceOn && oauth && connection.state === "none" ? (
                  <ServerAlert tone="blue">
                    {t("workspaceMcp.identityNotice")}
                  </ServerAlert>
                ) : null}
                {supported ? (
                  <ServerToolChanges server={server} actions={actions} />
                ) : null}
              </>
            )}
          </div>
        }
        target={
          supported &&
          !unchecked && {
            id: "mcp-tools",
            title: "workspaceMcp.toolRules.title",
            body: (
              <ConnectionParts>
                <ServerToolRules server={server} actions={actions} />
              </ConnectionParts>
            ),
          }
        }
        app={{
          id: "mcp-connection",
          title: "workspaceMcp.connection",
          body: (
            <ConnectionParts>
              {settled ? null : setup}
              {supported && connected ? (
                <SettingsSection
                  titleAs="h3"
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
                        : [
                            {
                              label: t("workspaceMcp.connectedBy"),
                              value: person,
                            },
                          ]),
                      ...(connection.connected_at
                        ? [
                            {
                              label: t("workspaceMcp.connectedAt"),
                              value: formatTimestamp(
                                connection.connected_at,
                                locale,
                              ),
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
                                  value: (
                                    <Code>{server.bearer?.last4 ?? "—"}</Code>
                                  ),
                                },
                          ]),
                    ]}
                  />
                </SettingsSection>
              ) : null}
              <UsingAgentsSection agents={server.agents} titleAs="h3" />
            </ConnectionParts>
          ),
        }}
        advanced={
          settled && {
            id: "mcp-advanced",
            parts: [
              t("workspaceMcp.register.url"),
              t("workspaceMcp.column.auth"),
              ...(noCredential ? [] : [t("workspaceMcp.how")]),
            ],
            ids: [],
            body: setup,
          }
        }
        danger={{
          id: "mcp-danger",
          body: (
            <>
              {supported && connected && !noCredential ? (
                <DangerZoneRow
                  title={t("workspaceMcp.disconnectTitle", { name })}
                  actionName={t("workspaceMcp.disconnectFor", { name })}
                  description={disconnects}
                  actionLabel={t("workspaceMcp.disconnect")}
                  disabled={busy}
                  onAction={() => actions.setRemoving("disconnect")}
                />
              ) : null}
              <DangerZoneRow
                title={t("workspaceMcp.deleteTitle", { name })}
                actionName={t("workspaceMcp.deleteFor", { name })}
                description={t("workspaceMcp.deleteConsequence")}
                actionLabel={t("workspaceMcp.delete")}
                disabled={busy}
                onAction={() => actions.setRemoving("delete")}
              />
            </>
          ),
        }}
      />
      <RemovalDialogs
        server={server}
        actions={actions}
        consequence={disconnects}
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
      <LayerBoxes
        server={server}
        open={dialog === "layers"}
        onClose={close}
        onOutcome={setOutcome}
        opener={opener}
      />
    </>
  );
}
