import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { PutWorkspaceMcpToolsRequest } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  ConfirmDialog,
  RowAction,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { useRole } from "../auth/guard.tsx";
import { McpImpactLine } from "../components/mcp-impact.tsx";
import { mcpServerTitle } from "../components/mcp-server-mark.tsx";
import {
  McpToolChangesNotice,
  mcpToolsReadOutcome,
} from "../components/mcp-tool-changes.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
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
import { usableTools, WorkspaceMcpTools } from "./workspace-mcp-tools.tsx";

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
  const [rulesOutcome, setRulesOutcome] = useState<Outcome | null>(null);
  const [removing, setRemoving] = useState<"disconnect" | "delete" | null>(
    null,
  );
  const [turnedOn, setTurnedOn] = useState<readonly string[]>([]);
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
  const turnOn = useServerWrite(
    (client, tools: readonly string[]) => {
      const chosen = Object.fromEntries(
        server.tools.flatMap(({ name: tool, choice }) =>
          choice ? [[tool, choice]] : [],
        ),
      );
      return unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/tools", {
          params,
          body: {
            tool_default: server.tool_default,
            tool_choices: {
              ...chosen,
              ...Object.fromEntries(
                tools.map((tool) => [tool, "allow" as const]),
              ),
            },
            expected_tool_default: server.tool_default,
            expected_tool_choices: chosen,
          },
        }),
      );
    },
    {
      onDone: (_, tools) => setTurnedOn((before) => [...before, ...tools]),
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
  const rules = useServerWrite(
    (client, body: PutWorkspaceMcpToolsRequest) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/tools", { params, body }),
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
  return {
    name,
    outcome,
    setOutcome,
    rulesOutcome,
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
      rules.isPending ||
      turnOn.isPending ||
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
    turnedOn,
    turnOn: (tools: readonly string[]) => {
      setOutcome(null);
      setRulesOutcome(null);
      turnOn.mutate(tools);
    },
    /** `reset` as WorkspaceMcpTools asks for it. */
    saveRules: (body: PutWorkspaceMcpToolsRequest, reset: () => void) => {
      setOutcome(null);
      setRulesOutcome(null);
      rules.mutate(body, {
        onSuccess: () => {
          setTurnedOn([]);
          reset();
        },
        onError: (error) => {
          if (isApiError(error, "VERSION_MISMATCH")) reset();
        },
      });
    },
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

/** What changed among the server's tools, and turning on the ones off since. */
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
      off={server.tools.flatMap(({ name, off }) =>
        // One that now writes is a decision for the list, tool by tool.
        off ? [{ name, reason: off, turnsOn: off !== "now_writes" }] : [],
      )}
      busy={actions.busy}
      onRead={
        server.connection.state === "active" ? actions.refresh : undefined
      }
      onTurnOn={actions.turnOn}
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

/** The tool table of a server's page. */
export function ServerToolRules({
  server,
  actions,
  each = false,
}: {
  readonly server: ListedMcpServer;
  readonly actions: McpServerActions;
  /** Tool by tool alone: what an undecided one does is chosen elsewhere. */
  readonly each?: boolean;
}) {
  return (
    <WorkspaceMcpTools
      server={server}
      busy={actions.busy}
      each={each}
      turnedOn={actions.turnedOn}
      actions={
        // The notice above asks for it once the tools changed.
        server.tools_unread ? null : (
          <ReadToolsAgain server={server} actions={actions} />
        )
      }
      outcome={<OutcomeLine outcome={actions.rulesOutcome} live />}
      onSave={actions.saveRules}
    />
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
