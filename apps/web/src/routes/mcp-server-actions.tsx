import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { PutMcpToolPermissionsRequest } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  ConfirmDialog,
  EmptyState,
  RowAction,
  RowList,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { useRole } from "../auth/guard.tsx";
import { ConnectionSection } from "../components/connection-page.tsx";
import { McpImpactLine } from "../components/mcp-impact.tsx";
import { mcpServerTitle } from "../components/mcp-server-mark.tsx";
import {
  IsolatedSentence,
  McpToolChangesNotice,
  mcpToolsReadOutcome,
} from "../components/mcp-tool-changes.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { ToolPermissions } from "../components/tool-permissions.tsx";
import { losingText } from "../components/using-agents.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { markMcpSignIn } from "./mcp-sign-in-mark.ts";
import {
  type ListedMcpServer,
  MCP_LEFT_OUT_MESSAGE,
  useServerWrite,
  workspaceMcpRefusal,
  workspaceMcpServersKey,
} from "./workspace-mcp-servers.tsx";
import { toolNotes, usableTools } from "./workspace-mcp-tools.ts";

const LIST = "/settings/workspace/mcp-servers";

/** What a server's own page does to it, and what came of the last one. */
export function useMcpServerActions(server: ListedMcpServer) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const role = useRole();
  const name = mcpServerTitle(server);
  const params = { path: { id: server.id } };
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [removing, setRemoving] = useState<"disconnect" | "delete" | null>(
    null,
  );
  const refused = (text: string) => {
    setRemoving(null);
    setOutcome({ kind: "error", text });
  };

  const [held, leaveFor] = useLeave();
  const start = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/workspace/mcp-servers/{id}/oauth/start", { params }),
        );
        markMcpSignIn(server.id, null);
        return authorization_url;
      }),
    onError: (error) => refused(workspaceMcpRefusal(t, error, role)),
  });
  const refresh = useServerWrite(
    (client) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/tools/refresh", { params }),
      ),
    {
      onDone: (answer) =>
        setOutcome(
          mcpToolsReadOutcome(
            t,
            name,
            answer.tool_changes,
            t("workspaceMcp.refreshed", {
              name,
              count: String(usableTools(answer.tools).length),
            }),
          ),
        ),
      onRefused: refused,
    },
  );
  const disconnect = useServerWrite(
    (client) =>
      unwrap(
        client.POST("/v1/workspace/mcp-servers/{id}/disconnect", { params }),
      ),
    {
      onDone: (answer) => {
        setRemoving(null);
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
      onRefused: refused,
    },
  );
  const remove = useServerWrite(
    (client) =>
      unwrap(client.DELETE("/v1/workspace/mcp-servers/{id}", { params })),
    {
      // This page goes with its server; the list says it was deleted.
      onDone: () =>
        void navigate({
          to: LIST,
          replace: true,
          state: (previous) => ({ ...previous, workspaceMcpDeleted: name }),
        }),
      onRefused: refused,
    },
  );
  const permissions = useServerWrite(
    (client, body: PutMcpToolPermissionsRequest) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/tools", { params, body }),
      ),
    { onDone: () => setOutcome(null), onRefused: refused },
  );
  return {
    name,
    outcome,
    setOutcome,
    permissions,
    /** The window that confirms taking the connection, or all of it, away. */
    removing,
    setRemoving,
    disconnect,
    remove,
    // `held`: another start is on its way out; a second would replace its flow.
    busy:
      held ||
      start.isPending ||
      refresh.isPending ||
      permissions.isPending ||
      disconnect.isPending ||
      remove.isPending,
    leaving: start.isPending,
    signIn: () => {
      setOutcome(null);
      start.mutate(undefined);
    },
    /** The connection was made on this page: the list on screen is old. */
    connected: (email: string) => {
      setOutcome({ kind: "notice", text: t("drive.connected", { email }) });
      void cache.invalidateQueries({
        queryKey: workspaceMcpServersKey(client),
      });
    },
    refresh: () => {
      setOutcome(null);
      refresh.mutate(undefined);
    },
    /** What the last read here found changed. */
    toolChanges: refresh.data?.tool_changes,
  };
}

export type McpServerActions = ReturnType<typeof useMcpServerActions>;

/** Why sessions go without the server, or without the workspace's account on it. */
export function StoppedNotices({
  server: { connection, session_left_out },
  manualClient,
}: {
  readonly server: ListedMcpServer;
  readonly manualClient: boolean;
}) {
  const { t } = useI18n();
  const reauth =
    connection.state === "needs_reauth" && connection.reauth_reason !== null
      ? connection.reauth_reason === "invalid_client" && manualClient
        ? t("workspaceMcp.reauth.invalid_client_manual")
        : t(`workspaceMcp.reauth.${connection.reauth_reason}`)
      : null;
  return (
    <>
      {session_left_out ? (
        <ServerAlert tone="amber">
          {t(MCP_LEFT_OUT_MESSAGE[session_left_out])}
        </ServerAlert>
      ) : null}
      {reauth ? <ServerAlert tone="amber">{reauth}</ServerAlert> : null}
    </>
  );
}

export function ServerAlert({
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

/** What changed among the server's tools. */
export function ServerToolChanges({
  server,
  actions,
}: {
  readonly server: ListedMcpServer;
  readonly actions: McpServerActions;
}) {
  return (
    <McpToolChangesNotice
      unread={server.tools_unread}
      changes={actions.toolChanges}
      busy={actions.busy}
      onRead={
        server.connection.state === "active" ? actions.refresh : undefined
      }
    />
  );
}

/** Reads the server's tools again, while it is connected. */
export function ReadToolsAgain({
  server,
  actions: { busy, name, refresh },
}: {
  readonly server: ListedMcpServer;
  readonly actions: McpServerActions;
}) {
  const { t } = useI18n();
  return server.connection.state === "active" ? (
    <RowAction
      disabled={busy}
      aria-label={t("workspaceMcp.refreshFor", { name })}
      onClick={refresh}
    >
      {t("workspaceMcp.refresh")}
    </RowAction>
  ) : null;
}

/** What every agent may do with the server's tools. */
export function ServerToolPermissions({
  server,
  actions,
  note,
  children,
}: {
  readonly server: ListedMcpServer;
  readonly actions: McpServerActions;
  /** What else this service does before a tool runs. */
  readonly note?: string;
  /** SettingRows of this service's own, above its tools. */
  readonly children?: ReactNode;
}) {
  const { t } = useI18n();
  const unlistable = server.tools_unlistable ?? null;
  const listed = server.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    read_only: tool.read_only,
    permission: tool.permission,
    fresh: tool.off !== undefined,
    notes: toolNotes(t, tool),
  }));
  const unlisted = (server.unlisted_tools_off ?? []).map(({ name }) => ({
    name,
    description: null,
    permission: "block" as const,
    fresh: true,
    notes: [t("workspaceMcp.toolRules.unlisted")],
  }));
  const tools = [...listed, ...unlisted].map((tool) => ({
    ...tool,
    floor: "allow" as const,
  }));
  return (
    <ConnectionSection
      description={[
        t("toolPermission.about"),
        note,
        server.tools_skipped > 0
          ? t("workspaceMcp.toolsSkipped", {
              count: String(server.tools_skipped),
            })
          : undefined,
      ]
        .filter((part) => part !== undefined)
        .join(" ")}
      actions={
        // The notice above asks for it once the tools changed.
        server.tools_unread ? null : (
          <ReadToolsAgain server={server} actions={actions} />
        )
      }
    >
      {unlistable === null ? null : (
        <Text as="p" variant="sub" className="wrap-anywhere">
          <IsolatedSentence
            template={t(
              unlistable.hint === "annotations"
                ? "workspaceMcp.toolRules.unlistableAnnotations"
                : "workspaceMcp.toolRules.unlistable",
              { hint: unlistable.hint, tool: "{tool}", value: "{value}" },
            )}
            isolated={{ tool: [unlistable.tool], value: [unlistable.value] }}
          />
        </Text>
      )}
      <RowList variant="joined" className="empty:hidden">
        {children}
      </RowList>
      {tools.length === 0 ? (
        <EmptyState framed title={t("workspaceMcp.toolRules.empty")} />
      ) : (
        <ToolPermissions
          tools={tools}
          scope="workspace"
          busy={actions.busy}
          save={actions.permissions}
        />
      )}
    </ConnectionSection>
  );
}

/** The windows that ask before the connection goes, or the server with it. */
export function RemovalDialogs({
  server,
  actions,
  consequence,
}: {
  readonly server: ListedMcpServer;
  readonly actions: McpServerActions;
  /** What disconnecting does, for how the workspace is connected. */
  readonly consequence: string;
}) {
  const { t } = useI18n();
  const { name, removing, setRemoving, setOutcome, disconnect, remove } =
    actions;
  const close = (open: boolean) => (open ? null : setRemoving(null));
  return (
    <>
      <ConfirmDialog
        open={removing === "disconnect"}
        onOpenChange={close}
        title={t("workspaceMcp.disconnectTitle", { name })}
        consequence={
          <>
            {consequence}
            {removing === "disconnect" ? (
              <McpImpactLine serverId={server.id} />
            ) : null}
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
        open={removing === "delete"}
        onOpenChange={close}
        title={t("workspaceMcp.deleteTitle", { name })}
        consequence={
          <>
            {t("workspaceMcp.deleteConsequence")}
            {server.agents ? (
              <span className="mt-2 block wrap-anywhere">
                {losingText(t, server.agents)}
              </span>
            ) : null}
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
    </>
  );
}
