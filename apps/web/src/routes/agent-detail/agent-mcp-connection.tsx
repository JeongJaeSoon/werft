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
import { Badge, ConfirmDialog, RowAction, Text } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { refusalText, useRole } from "../../auth/guard.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { isMessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { useLeave } from "../../services.tsx";
import { markMcpSignIn } from "../mcp-sign-in-mark.ts";
import { FormDialog } from "../settings-entries.tsx";
import { MCP_STATE_BADGE, TokenInput } from "../workspace-mcp-servers.tsx";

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
  const [held, leaveFor] = useLeave();
  const [dialog, setDialog] = useState<
    "none" | "token" | "signIn" | "disconnect"
  >("none");
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const { name } = server;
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
  // `held`: another start is on its way out; a second would replace its flow.
  const busy =
    held || start.isPending || save.isPending || disconnect.isPending;
  const { state, accepted_auth_kinds: accepted } = connection;
  if (accepted.length === 0) return null;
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
  ].filter((line) => line !== null);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Text as="span" variant="meta">
          {t("agentMcpConnection.title")}
        </Text>
        <Badge variant={MCP_STATE_BADGE[state]}>
          {t(`workspaceMcp.state.${state}`)}
        </Badge>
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
      {/* A disconnected server keeps the tools it was read with. */}
      {connection.allowed &&
      server.state === "none" &&
      server.tool_count === 0 ? (
        <Text as="span" variant="meta">
          {t(
            connection.workspace_allowed === false
              ? "agentMcpConnection.noToolsWorkspaceOff"
              : "agentMcpConnection.noToolsYet",
          )}
        </Text>
      ) : null}
      {connection.reauth_reason === null ? null : (
        <Text as="span" variant="meta">
          {t(`workspaceMcp.reauth.${connection.reauth_reason}`)}
        </Text>
      )}
      {manages && connection.allowed ? (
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
              disabled={busy}
              aria-label={t("agentMcpConnection.signInFor", { name })}
              onClick={() => setDialog("signIn")}
            >
              {start.isPending || held
                ? t("workspaceMcp.connecting")
                : t("agentMcpConnection.signIn")}
            </RowAction>
          ) : null}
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
        consequence={t(
          connection.auth_kind === "bearer"
            ? "agentMcpConnection.disconnectTokenConsequence"
            : "agentMcpConnection.disconnectConsequence",
        )}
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
    </div>
  );
}
