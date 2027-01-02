import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  DangerZoneRow,
  EmptyState,
  formatTimestamp,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowAction,
  SettingRow,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { type MouseEvent, type ReactNode, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { AddressWords } from "../components/address-code.tsx";
import {
  CONNECTION_STATUS,
  ConnectionPage,
  ConnectionSection,
} from "../components/connection-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  isGoogleDrive,
  mcpServerTitle,
} from "../components/mcp-server-mark.tsx";
import { McpStateBadge } from "../components/mcp-state-badge.tsx";
import { OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { UsingAgentRows } from "../components/using-agents.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { GoogleDriveServer } from "./google-drive-server.tsx";
import {
  RemovalDialogs,
  ServerAlert,
  ServerToolChanges,
  ServerToolPermissions,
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
  ReplaceToken,
  SetClient,
  TakenBoxes,
  workspaceMcpServersQuery,
} from "./workspace-mcp-servers.tsx";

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
  const connected = connection.state !== "none";

  const account = unchecked
    ? t("workspaceMcp.state.none")
    : noCredential
      ? t("workspaceMcp.actingAs.none")
      : [
          connected
            ? (connection.connected_by?.display_name ??
              t("workspaceMcp.actingAs.unknown"))
            : null,
          authName(t, server.auth_kind),
          connected && server.bearer?.last4
            ? `${t("workspaceMcp.lastFour")} ${server.bearer.last4}`
            : null,
          connection.connected_at
            ? formatTimestamp(connection.connected_at, locale)
            : null,
        ]
          .filter((part) => part !== null)
          .join(" · ");
  const connects = unchecked ? (
    supported ? (
      <ConnectImported server={server} onOutcome={setOutcome} />
    ) : undefined
  ) : supported && !noCredential ? (
    <>
      {oauth ? (
        <RowAction
          disabled={busy || needsClient}
          aria-label={t(
            connected ? "workspaceMcp.reconnectFor" : "workspaceMcp.connectFor",
            { name },
          )}
          busy={actions.leaving && t("workspaceMcp.connecting")}
          onClick={signIn}
        >
          {t(connected ? "workspaceMcp.reconnect" : "workspaceMcp.connect")}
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
  ) : undefined;

  return (
    <>
      <ConnectionPage
        appFirst
        status={
          <div className={CONNECTION_STATUS}>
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
                {workspaceOn && oauth && !connected ? (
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
        app={{
          id: "mcp-connection",
          title: "workspaceMcp.connection",
          body: (
            <ConnectionSection
              badge={
                unchecked ? (
                  <Badge variant="amber">{t(uncheckedState(server))}</Badge>
                ) : (
                  <McpStateBadge state={connection.state} />
                )
              }
              description={
                noCredential ? undefined : t("workspaceMcp.recorded")
              }
              rows={
                <>
                  <SettingRow
                    title={t("workspaceMcp.register.url")}
                    describesValue
                    description={
                      <Code className="wrap-anywhere">
                        <AddressWords address={server.url} />
                      </Code>
                    }
                  />
                  {workspaceOn ? (
                    <SettingRow
                      title={t("workspaceMcp.account")}
                      describesValue
                      description={account}
                      actions={connects}
                    />
                  ) : null}
                  {oauth && connected ? (
                    <SettingRow
                      title={t("workspaceMcp.grantedScope")}
                      describesValue
                      description={
                        connection.granted_scope ? (
                          <Code className="wrap-anywhere">
                            {connection.granted_scope}
                          </Code>
                        ) : (
                          t("workspaceMcp.grantedScopeNone")
                        )
                      }
                    />
                  ) : null}
                  {supported && !noCredential && !unchecked ? (
                    <SettingRow
                      title={t("workspaceMcp.accepted")}
                      describesValue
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
                  ) : null}
                  {supported && setsClient ? (
                    <SettingRow
                      title={t("workspaceMcp.clientRow")}
                      describesValue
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
                  {supported && !noCredential && layers && !unchecked ? (
                    <SettingRow
                      title={t("workspaceMcp.layers")}
                      describesValue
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
          ),
        }}
        target={
          supported &&
          !unchecked && {
            id: "mcp-tools",
            title: "toolPermission.title",
            body: <ServerToolPermissions server={server} actions={actions} />,
          }
        }
        recent={
          server.agents
            ? {
                id: "mcp-agents",
                title: "usingAgents.title",
                body: (
                  <ConnectionSection
                    rows={<UsingAgentRows agents={server.agents} />}
                  />
                ),
              }
            : null
        }
        danger={{
          id: "mcp-danger",
          body: (
            <>
              {supported && connected && !noCredential ? (
                <DangerZoneRow
                  title={t("workspaceMcp.disconnectTitle", { name })}
                  actionName={t("workspaceMcp.disconnectFor", { name })}
                  description={t("workspaceMcp.disconnectRow")}
                  actionLabel={t("workspaceMcp.disconnect")}
                  disabled={busy}
                  onAction={() => actions.setRemoving("disconnect")}
                />
              ) : null}
              <DangerZoneRow
                title={t("workspaceMcp.deleteTitle", { name })}
                actionName={t("workspaceMcp.deleteFor", { name })}
                description={t("workspaceMcp.deleteRow")}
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
        consequence={t(
          oauth
            ? "workspaceMcp.disconnectConsequence"
            : "workspaceMcp.disconnectTokenConsequence",
        )}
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
