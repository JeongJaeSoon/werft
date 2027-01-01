import { useMutation } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentMcpConnection,
  AgentWorkspaceMcpServer,
  AgentWorkspaceMcpServerList,
  DisconnectAgentMcpConnectionResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  RowAction,
  StatusText,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { McpImpactLine } from "../../components/mcp-impact.tsx";
import {
  isGoogleDrive,
  mcpServerTitle,
} from "../../components/mcp-server-mark.tsx";
import {
  McpToolChangesNotice,
  mcpToolsReadOutcome,
} from "../../components/mcp-tool-changes.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { isMessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { useLeave } from "../../services.tsx";
import { DriveConnect, type DriveStep } from "../google-drive-connect.tsx";
import { DriveFolder, DriveSlidesOff } from "../google-drive-folder.tsx";
import { markMcpSignIn } from "../mcp-sign-in-mark.ts";
import { FormDialog } from "../settings-entries.tsx";
import { MCP_STATE_DOT, TokenInput } from "../workspace-mcp-servers.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The server the OAuth callback page just connected the agent to. */
    readonly agentMcpConnected?: string;
  }
}

/** The words for a refused write: the server's reason, then the role's. */
function agentMcpRefusal(
  t: Translate,
  error: ApiError,
  role: Parameters<typeof refusalText>[3],
): string {
  const reason = reasonCode(error);
  if (reason === "layer_off") return t("agentMcpConnection.notTaken");
  const key = `workspaceMcp.error.${String(reason)}`;
  return isMessageKey(key)
    ? t(key)
    : refusalText(t, error, "agent.manage", role);
}

/** Tells once of the connection the OAuth callback page just made. */
export function useAgentMcpConnected(
  onOutcome: (outcome: Outcome | null) => void,
) {
  const { t } = useI18n();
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
}

/**
 * The agent's own connection to the server: a token or a sign-in of its own,
 * apart from the workspace's. The token comes first, since a sign-in puts
 * the person's own name on what the agent does.
 */
export function AgentConnection({
  agentId,
  server,
  connection,
  manages,
  onServers,
  onRefused,
  onOutcome,
}: {
  readonly agentId: string;
  readonly server: AgentWorkspaceMcpServer;
  readonly connection: AgentMcpConnection;
  readonly manages: boolean;
  /** The agent's servers as a write answered them. */
  readonly onServers: (servers: AgentWorkspaceMcpServerList) => void;
  /** A refused write: the list on screen may be old. */
  readonly onRefused: () => void;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const managesWorkspace = useHasPermission("workspace.manage");
  const [held, leaveFor] = useLeave();
  const [dialog, setDialog] = useState<
    "none" | "token" | "signIn" | "disconnect"
  >("none");
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [step, setStep] = useState<DriveStep | null>(null);
  const name = mcpServerTitle(server);
  const drive = isGoogleDrive(server);
  const params = { path: { id: agentId, server_id: server.server_id } };
  const close = () => {
    setDialog("none");
    setFormError(null);
  };
  const refused = (error: ApiError) => {
    close();
    onOutcome({ kind: "error", text: agentMcpRefusal(t, error, role) });
    onRefused();
  };

  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const answer = await unwrap(
          client.POST(
            "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/start",
            { params },
          ),
        );
        markMcpSignIn(server.server_id, { kind: "agent", id: agentId });
        return answer.authorization_url;
      }),
    onError: refused,
  });
  const save = useMutation<AgentWorkspaceMcpServerList, ApiError, string>({
    // The variables hold the token; keep them nowhere once the write ends.
    gcTime: 0,
    mutationFn: async (value) => {
      const answer = await unwrap(
        client.PUT("/v1/agents/{id}/mcp/workspace-servers/{server_id}/token", {
          params,
          body: { token: value },
        }),
      );
      return answer.servers;
    },
    onSuccess: (servers) => {
      onServers(servers);
      close();
      onOutcome({
        kind: "notice",
        text: t("agentMcpConnection.tokenSaved", { name }),
      });
    },
    onError: (error) => setFormError(agentMcpRefusal(t, error, role)),
  });
  const disconnect = useMutation<
    DisconnectAgentMcpConnectionResponse,
    ApiError
  >({
    mutationFn: () =>
      unwrap(
        client.POST(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/disconnect",
          { params },
        ),
      ),
    onSuccess: (answer) => {
      onServers(answer.servers);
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
    onError: refused,
  });
  const refresh = useMutation<AgentWorkspaceMcpServerList, ApiError>({
    mutationFn: async () => {
      const answer = await unwrap(
        client.POST(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools/refresh",
          { params },
        ),
      );
      return answer.servers;
    },
    onMutate: () => onOutcome(null),
    onSuccess: (servers) => {
      onServers(servers);
      onOutcome(
        mcpToolsReadOutcome(
          t,
          name,
          connectionIn(servers)?.tool_changes,
          t("personalMcp.refreshed", { name }),
          connectionIn(servers)?.tool_count !== null,
        ),
      );
    },
    onError: refused,
  });
  const connectionIn = (servers: AgentWorkspaceMcpServerList | undefined) =>
    servers?.items.find((one) => one.server_id === server.server_id)
      ?.agent_connection;
  // `held`: another start is on its way out; a second would replace its flow.
  const busy =
    held ||
    start.isPending ||
    save.isPending ||
    refresh.isPending ||
    disconnect.isPending;
  const { state, accepted_auth_kinds: accepted } = connection;
  const off = server.tools.flatMap(({ name: tool, off: reason }) =>
    reason ? [{ name: tool, reason, turnsOn: false }] : [],
  );
  const read =
    manages && state === "active" ? () => refresh.mutate() : undefined;
  const changed = (
    <McpToolChangesNotice
      unread={connection.tools_unread}
      changes={connectionIn(refresh.data)?.tool_changes}
      off={off}
      busy={busy}
      onRead={read}
      note={
        managesWorkspace ? (
          <TextLink asChild>
            <Link
              to="/settings/workspace/mcp-servers/$serverId"
              params={{ serverId: server.server_id }}
            >
              {t("mcpToolChanges.turnOnInSettings")}
            </Link>
          </TextLink>
        ) : (
          t("mcpToolChanges.ownerTurnsOn")
        )
      }
    />
  );
  if (accepted.length === 0) return changed;
  const fresh = state === "none";
  // A later server may name a kind this console does not know.
  const kind = `workspaceMcp.auth.${connection.auth_kind}`;
  const details = [
    connection.auth_kind === null
      ? null
      : t(isMessageKey(kind) ? kind : "workspaceMcp.auth.unsupported"),
    connection.bearer_last4 === null
      ? null
      : `${t("workspaceMcp.lastFour")} ${connection.bearer_last4}`,
    connection.connected_by === null
      ? null
      : t("agentMcpConnection.connectedBy", {
          name: connection.connected_by.display_name,
        }),
    connection.tool_count == null
      ? null
      : t("workspaceMcp.tools", { count: String(connection.tool_count) }),
  ].filter((line) => line !== null);

  const notReady = connection.sign_in_ready === false;
  // What changed, above, asks for it itself.
  const readAgain =
    read && !connection.tools_unread ? (
      <RowAction
        disabled={busy}
        aria-label={t("agentMcpConnection.refreshFor", { name })}
        onClick={read}
      >
        {t("workspaceMcp.refresh")}
      </RowAction>
    ) : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="my-2 flex flex-col gap-3 empty:hidden">{changed}</div>
      {drive ? (
        <>
          <DriveAccount
            server={server}
            connection={connection}
            manages={manages}
            actions={
              manages && connection.allowed ? (
                <>
                  <RowAction
                    {...(state === "active"
                      ? {}
                      : { variant: "default" as const })}
                    disabled={busy}
                    onClick={(event) => {
                      onOutcome(null);
                      setOpener(event.currentTarget);
                      setStep("how");
                    }}
                  >
                    {t(
                      start.isPending || held
                        ? "workspaceMcp.connecting"
                        : fresh
                          ? "drive.connect.agent"
                          : state === "active"
                            ? "drive.details.again"
                            : "workspaceMcp.reconnect",
                    )}
                  </RowAction>
                  {connection.account?.service_account && state === "active" ? (
                    <RowAction
                      disabled={busy}
                      onClick={(event) => {
                        onOutcome(null);
                        setOpener(event.currentTarget);
                        setStep("share");
                      }}
                    >
                      {t("drive.details.folders")}
                    </RowAction>
                  ) : null}
                  {readAgain}
                  {fresh ? null : (
                    <RowAction
                      variant="danger"
                      disabled={busy}
                      onClick={() => setDialog("disconnect")}
                    >
                      {t("personalMcp.disconnect")}
                    </RowAction>
                  )}
                </>
              ) : null
            }
          />
          {manages && state === "active" ? (
            <>
              <DriveFolder
                serverId={server.server_id}
                subject={{ kind: "agent", agentId }}
                connectedAt={connection.connected_at}
                onOutcome={onOutcome}
              />
              <DriveSlidesOff kind="agent" tools={server.tools} />
            </>
          ) : null}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Text as="span" variant="meta">
              {t("agentMcpConnection.title")}
            </Text>
            <StatusText status={MCP_STATE_DOT[state]}>
              {t(`workspaceMcp.state.${state}`)}
            </StatusText>
            {details.length > 0 ? (
              <Text as="span" variant="meta" className="wrap-anywhere">
                {details.join(" · ")}
              </Text>
            ) : null}
          </div>
          <Text as="span" variant="meta">
            {t(
              connection.allowed
                ? "agentMcpConnection.use"
                : "agentMcpConnection.notTaken",
            )}
          </Text>
          {connection.reauth_reason === null ? null : (
            <Text as="span" variant="meta">
              {t(`workspaceMcp.reauth.${connection.reauth_reason}`)}{" "}
              {t("agentMcpConnection.again")}
            </Text>
          )}
          {notReady && accepted.includes("oauth") && connection.allowed ? (
            <Text as="span" variant="meta">
              {t("workspaceMcp.signInNotReady")}
            </Text>
          ) : null}
        </>
      )}
      {!drive && manages && connection.allowed ? (
        <div className="flex flex-wrap gap-1">
          {accepted.includes("bearer") ? (
            <RowAction
              disabled={busy}
              aria-label={t("agentMcpConnection.tokenFor", { name })}
              onClick={(event) => {
                setOpener(event.currentTarget);
                setDialog("token");
              }}
            >
              {t("agentMcpConnection.token")}
            </RowAction>
          ) : null}
          {accepted.includes("oauth") ? (
            <RowAction
              disabled={busy || notReady}
              aria-label={t("agentMcpConnection.signInFor", { name })}
              busy={(start.isPending || held) && t("workspaceMcp.connecting")}
              onClick={() => setDialog("signIn")}
            >
              {t("agentMcpConnection.signIn")}
            </RowAction>
          ) : null}
          {readAgain}
          {fresh ? null : (
            <RowAction
              variant="danger"
              disabled={busy}
              aria-label={t("agentMcpConnection.disconnectFor", { name })}
              onClick={() => setDialog("disconnect")}
            >
              {t("agentMcpConnection.disconnect")}
            </RowAction>
          )}
        </div>
      ) : null}
      <ConfirmDialog
        open={dialog === "signIn"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("agentMcpConnection.signInTitle", { name })}
        consequence={t("agentMcpConnection.signInConsequence")}
        busy={start.isPending || held}
        confirmLabel={t("agentMcpConnection.signIn")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          onOutcome(null);
          start.mutate();
        }}
      />
      <ConfirmDialog
        open={dialog === "disconnect"}
        onOpenChange={(open) => (open ? null : close())}
        title={t("agentMcpConnection.disconnectTitle", { name })}
        consequence={
          <>
            {t(
              drive
                ? "drive.agentAccount.disconnect"
                : connection.auth_kind === "bearer"
                  ? "agentMcpConnection.disconnectTokenConsequence"
                  : "agentMcpConnection.disconnectConsequence",
            )}
            {dialog === "disconnect" ? (
              <McpImpactLine serverId={server.server_id} agentId={agentId} />
            ) : null}
          </>
        }
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("agentMcpConnection.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          onOutcome(null);
          disconnect.mutate();
        }}
      />
      <FormDialog
        open={dialog === "token"}
        onOpenChange={(open) => (open ? null : close())}
        pending={save.isPending}
        opener={opener}
        title={t("agentMcpConnection.tokenTitle", { name })}
        description={t("agentMcpConnection.tokenBody")}
        error={formError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setFormError(null);
          onOutcome(null);
          save.mutate(
            String(form.get("token")),
            // Detach the observer so the settled write and its token go now.
            { onSettled: () => save.reset() },
          );
        }}
      >
        <TokenInput
          label={t("workspaceMcp.register.token")}
          name="token"
          hint={t("workspaceMcp.register.tokenHint")}
        />
      </FormDialog>
      {drive ? (
        <DriveConnect
          step={step}
          onStep={setStep}
          serverId={server.server_id}
          subject={{ kind: "agent", agentId }}
          email={connection.account?.email}
          googleBody={t(
            notReady ? "drive.google.blocked" : "drive.google.agent",
          )}
          googleDisabled={notReady}
          onGoogle={() => {
            setStep(null);
            setDialog("signIn");
          }}
          onConnected={(connected) => {
            if (connected.kind !== "agent") return;
            onServers(connected.servers);
            onOutcome({
              kind: "notice",
              text: t("agentMcpConnection.connected", { name }),
            });
          }}
          opener={opener}
        />
      ) : null}
    </div>
  );
}

/** Which Google account the agent works in, and what that lets it see. */
function DriveAccount({
  server,
  connection: { state, account, allowed, connected_by },
  manages,
  actions,
}: {
  readonly server: AgentWorkspaceMcpServer;
  readonly connection: AgentMcpConnection;
  /** Only who does is told which account it is. */
  readonly manages: boolean;
  readonly actions: ReactNode;
}) {
  const { t } = useI18n();
  const title = t(
    state === "active"
      ? manages
        ? "drive.details.noEmail"
        : "drive.agentAccount.connected"
      : state === "needs_reauth"
        ? "drive.agentAccount.again"
        : server.state === "active"
          ? "drive.agentAccount.workspace"
          : "drive.agentAccount.none",
  );
  const body = !allowed
    ? "agentMcpConnection.notTaken"
    : state === "needs_reauth"
      ? "drive.agentAccount.againBody"
      : state === "active"
        ? !manages && account === undefined
          ? "drive.agentAccount.connectedBody"
          : account?.service_account
            ? "drive.agentAccount.key"
            : "drive.agentAccount.google"
        : server.state === "active"
          ? "drive.agentAccount.workspaceBody"
          : "drive.agentAccount.noneBody";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <Text as="span" weight="medium" className="wrap-anywhere">
          {account?.email ?? title}
        </Text>
        {account && state === "needs_reauth" ? (
          <Text as="span" variant="meta">
            {title}
          </Text>
        ) : null}
        <Text as="span" variant="meta">
          {t(body)}
        </Text>
        {connected_by === null ? null : (
          <Text as="span" variant="meta" className="wrap-anywhere">
            {t("agentMcpConnection.connectedBy", {
              name: connected_by.display_name,
            })}
          </Text>
        )}
      </div>
      <div className="flex flex-wrap gap-1">{actions}</div>
    </div>
  );
}
