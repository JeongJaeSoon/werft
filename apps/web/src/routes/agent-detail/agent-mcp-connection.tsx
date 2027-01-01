import { useMutation } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentMcpConnection,
  AgentWorkspaceMcpServer,
  AgentWorkspaceMcpServerList,
  DisconnectAgentMcpConnectionResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { ConfirmDialog, RowAction, SettingRow } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { McpImpactLine } from "../../components/mcp-impact.tsx";
import {
  isGoogleDrive,
  mcpServerTitle,
} from "../../components/mcp-server-mark.tsx";
import { mcpToolsReadOutcome } from "../../components/mcp-tool-changes.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { isMessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { useLeave } from "../../services.tsx";
import { DriveConnect, type DriveStep } from "../google-drive-connect.tsx";
import { markMcpSignIn } from "../mcp-sign-in-mark.ts";
import { FormDialog } from "../settings-entries.tsx";
import { TokenInput } from "../workspace-mcp-servers.tsx";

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
      search: true,
      replace: true,
      state: ({ agentMcpConnected: _, ...rest }) => rest,
    });
  }, [connected, navigate, onOutcome, t]);
}

type Asked = "none" | "token" | "signIn" | "disconnect";

/**
 * What is done to the agent's own connection to a server: a token or a sign-in
 * of its own, apart from the workspace's.
 */
export function useAgentConnection({
  agentId,
  server,
  onServers,
  onRefused,
  onOutcome,
}: {
  readonly agentId: string;
  readonly server: AgentWorkspaceMcpServer;
  /** The agent's servers as a write answered them. */
  readonly onServers: (servers: AgentWorkspaceMcpServerList) => void;
  /** A refused write: the list on screen may be old. */
  readonly onRefused: () => void;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const [held, leaveFor] = useLeave();
  const [asked, setAsked] = useState<Asked>("none");
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [step, setStep] = useState<DriveStep | null>(null);
  const name = mcpServerTitle(server);
  const params = { path: { id: agentId, server_id: server.server_id } };
  const close = () => {
    setAsked("none");
    setFormError(null);
  };
  const refused = (error: ApiError) => {
    close();
    onOutcome({ kind: "error", text: agentMcpRefusal(t, error, role) });
    onRefused();
  };
  const connectionIn = (servers: AgentWorkspaceMcpServerList | undefined) =>
    servers?.items.find((one) => one.server_id === server.server_id)
      ?.agent_connection;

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
  return {
    agentId,
    server,
    name,
    asked,
    step,
    setStep,
    opener,
    formError,
    save,
    disconnect,
    close,
    onServers,
    onOutcome,
    leaving: start.isPending || held,
    // `held`: another start is on its way out; a second would replace its flow.
    busy:
      held ||
      start.isPending ||
      save.isPending ||
      refresh.isPending ||
      disconnect.isPending,
    /** Opens the window of a button, and gives the button its focus back. */
    ask: (next: Asked | DriveStep, by?: HTMLElement) => {
      onOutcome(null);
      if (by) setOpener(by);
      if (next === "how" || next === "share") setStep(next);
      else setAsked(next as Asked);
    },
    signIn: () => {
      onOutcome(null);
      start.mutate();
    },
    saveToken: (value: string) => {
      setFormError(null);
      onOutcome(null);
      // Detach the observer so the settled write and its token go now.
      save.mutate(value, { onSettled: () => save.reset() });
    },
    readTools: () => refresh.mutate(),
    /** What the last read here found changed. */
    toolChanges: connectionIn(refresh.data)?.tool_changes,
  };
}

export type AgentConnection = ReturnType<typeof useAgentConnection>;

/**
 * The agent's own account on the server, and the ways to give it one. The
 * token comes first, since a sign-in puts the person's own name on what the
 * agent does.
 */
export function AgentAccountRow({
  connection,
  actions: { server, name, busy, leaving, ask },
  manages,
}: {
  readonly connection: AgentMcpConnection;
  readonly actions: AgentConnection;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  const title = t("agentMcpConnection.title");
  const { state, accepted_auth_kinds: accepted } = connection;
  const fresh = state === "none";
  if (isGoogleDrive(server))
    return (
      <SettingRow
        title={title}
        description={driveAccountText(t, server, connection, manages)}
        actions={
          manages ? (
            <>
              {connection.account?.service_account && state === "active" ? (
                <RowAction
                  disabled={busy}
                  onClick={(event) => ask("share", event.currentTarget)}
                >
                  {t("drive.details.folders")}
                </RowAction>
              ) : null}
              <RowAction
                {...(state === "active" ? {} : { variant: "default" as const })}
                disabled={busy}
                onClick={(event) => ask("how", event.currentTarget)}
              >
                {t(
                  leaving
                    ? "workspaceMcp.connecting"
                    : fresh
                      ? "drive.connect.agent"
                      : state === "active"
                        ? "drive.details.again"
                        : "workspaceMcp.reconnect",
                )}
              </RowAction>
            </>
          ) : undefined
        }
      />
    );
  // A later server may name a kind this console does not know.
  const kind = `workspaceMcp.auth.${connection.auth_kind}`;
  const said = [
    fresh ? t("workspaceMcp.state.none") : null,
    connection.connected_by?.display_name,
    connection.auth_kind === null
      ? null
      : t(isMessageKey(kind) ? kind : "workspaceMcp.auth.unsupported"),
    connection.bearer_last4 === null
      ? null
      : `${t("workspaceMcp.lastFour")} ${connection.bearer_last4}`,
  ].filter(Boolean);
  const again = !fresh && connection.auth_kind === "oauth";
  return (
    <SettingRow
      title={title}
      description={said.join(" · ")}
      describesValue
      actions={
        manages ? (
          <>
            {accepted.includes("bearer") ? (
              <RowAction
                disabled={busy}
                aria-label={t("agentMcpConnection.tokenFor", { name })}
                onClick={(event) => ask("token", event.currentTarget)}
              >
                {t("agentMcpConnection.token")}
              </RowAction>
            ) : null}
            {accepted.includes("oauth") ? (
              <RowAction
                disabled={busy || connection.sign_in_ready === false}
                aria-label={t(
                  again
                    ? "workspaceMcp.reconnectFor"
                    : "agentMcpConnection.signInFor",
                  { name },
                )}
                busy={leaving && t("workspaceMcp.connecting")}
                onClick={() => ask("signIn")}
              >
                {t(
                  again
                    ? "workspaceMcp.reconnect"
                    : "agentMcpConnection.signIn",
                )}
              </RowAction>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

/** Which Google account the agent works in, and what that lets it see. */
function driveAccountText(
  t: Translate,
  server: AgentWorkspaceMcpServer,
  { state, account }: AgentMcpConnection,
  /** Only who does is told which account it is. */
  manages: boolean,
): string {
  const byWorkspace = server.state === "active";
  if (state === "needs_reauth")
    return account?.email ?? t("drive.agentAccount.again");
  if (state === "none")
    return [
      t(
        byWorkspace
          ? "drive.agentAccount.workspace"
          : "drive.agentAccount.none",
      ),
      t(
        byWorkspace
          ? "drive.agentAccount.workspaceBody"
          : "drive.agentAccount.noneBody",
      ),
    ].join(" · ");
  if (!manages && account === undefined)
    return t("drive.agentAccount.connected");
  return [
    account?.email ?? t("drive.details.noEmail"),
    t(
      account?.service_account
        ? "drive.agentAccount.key"
        : "drive.agentAccount.google",
    ),
  ].join(" · ");
}

/** The windows that ask for a token, a sign-in or the end of the connection. */
export function AgentConnectionWindows({
  connection,
  actions,
}: {
  readonly connection: AgentMcpConnection;
  readonly actions: AgentConnection;
}) {
  const { t } = useI18n();
  const { agentId, server, name, asked, opener, close, save, disconnect } =
    actions;
  const drive = isGoogleDrive(server);
  const notReady = connection.sign_in_ready === false;
  const onOpenChange = (open: boolean) => (open ? null : close());
  return (
    <>
      <ConfirmDialog
        open={asked === "signIn"}
        onOpenChange={onOpenChange}
        title={t("agentMcpConnection.signInTitle", { name })}
        consequence={t("agentMcpConnection.signInConsequence")}
        busy={actions.leaving}
        confirmLabel={t("agentMcpConnection.signIn")}
        cancelLabel={t("common.cancel")}
        onConfirm={actions.signIn}
      />
      <ConfirmDialog
        open={asked === "disconnect"}
        onOpenChange={onOpenChange}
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
            {asked === "disconnect" ? (
              <McpImpactLine serverId={server.server_id} agentId={agentId} />
            ) : null}
          </>
        }
        tone="danger"
        busy={disconnect.isPending}
        confirmLabel={t("agentMcpConnection.disconnect")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          actions.onOutcome(null);
          disconnect.mutate();
        }}
      />
      <FormDialog
        open={asked === "token"}
        onOpenChange={onOpenChange}
        pending={save.isPending}
        opener={opener}
        title={t("agentMcpConnection.tokenTitle", { name })}
        description={t("agentMcpConnection.tokenBody")}
        error={actions.formError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => actions.saveToken(String(form.get("token")))}
      >
        <TokenInput
          label={t("workspaceMcp.register.token")}
          name="token"
          hint={t("workspaceMcp.register.tokenHint")}
        />
      </FormDialog>
      {drive ? (
        <DriveConnect
          step={actions.step}
          onStep={actions.setStep}
          serverId={server.server_id}
          subject={{ kind: "agent", agentId }}
          email={connection.account?.email}
          googleBody={t(
            notReady ? "drive.google.blocked" : "drive.google.agent",
          )}
          googleDisabled={notReady}
          onGoogle={() => {
            actions.setStep(null);
            actions.ask("signIn");
          }}
          onConnected={(connected) => {
            if (connected.kind !== "agent") return;
            actions.onServers(connected.servers);
            actions.onOutcome({
              kind: "notice",
              text: t("agentMcpConnection.connected", { name }),
            });
          }}
          opener={opener}
        />
      ) : null}
    </>
  );
}
