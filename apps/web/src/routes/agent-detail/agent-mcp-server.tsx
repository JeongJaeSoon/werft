import { Link } from "@tanstack/react-router";
import type { Agent, AgentWorkspaceMcpServer } from "@werft-ai/contracts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  DangerZoneRow,
  EmptyState,
  MoreLink,
  PageHeadPart,
  RowAction,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { useHasPermission } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { useAllowRules } from "../../components/allow-rules-data.ts";
import {
  CONNECTION_STATUS,
  ConnectionPage,
  ConnectionSection,
} from "../../components/connection-page.tsx";
import {
  isGoogleDrive,
  mcpServerTitle,
} from "../../components/mcp-server-mark.tsx";
import { McpStateBadge } from "../../components/mcp-state-badge.tsx";
import { McpToolChangesNotice } from "../../components/mcp-tool-changes.tsx";
import { OutcomeLine } from "../../components/outcome.tsx";
import {
  type RuledTool,
  ToolPermissions,
} from "../../components/tool-permissions.tsx";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import { DriveFolder, DriveSlidesOff } from "../google-drive-folder.tsx";
import { ServerAlert } from "../mcp-server-actions.tsx";
import { MCP_LEFT_OUT_MESSAGE } from "../workspace-mcp-servers.tsx";
import { toolNotes } from "../workspace-mcp-tools.ts";
import {
  AgentAccountRow,
  AgentConnectionWindows,
  useAgentConnection,
} from "./agent-mcp-connection.tsx";
import {
  type AgentMcp,
  AgentMcpUnread,
  noToolsText,
  ServerSwitch,
  standingState,
  useAgentMcp,
  useAgentToolPermissions,
} from "./workspace-mcp.tsx";

/** One of the workspace's MCP servers as one agent uses it, by its name. */
export function AgentMcpServerPage({
  agent,
  name,
}: {
  readonly agent: Agent;
  readonly name: string;
}) {
  const { t } = useI18n();
  const mcp = useAgentMcp(agent.id);
  const items = mcp.servers.data?.items;
  if (items === undefined) return <AgentMcpUnread servers={mcp.servers} />;
  const server = items.find((one) => one.name === name);
  return server ? (
    <Server key={server.server_id} agent={agent} server={server} mcp={mcp} />
  ) : (
    <EmptyState framed title={t("workspaceMcp.notFound")} />
  );
}

/** Whose name the workspace's connection has, or why it has none. */
function workspaceAccountText(
  t: Translate,
  { unchecked, state, connected_by, agent_connection }: AgentWorkspaceMcpServer,
): string {
  if (unchecked) return t("workspaceMcp.unchecked.check");
  if (agent_connection?.workspace_allowed === false)
    return t("workspaceMcp.error.layer_off");
  if (state === "none") return t("workspaceMcp.state.none");
  if (agent_connection?.accepted_auth_kinds.length === 0)
    return t("workspaceMcp.auth.none");
  return [
    connected_by?.display_name ?? t("workspaceMcp.actingAs.unknown"),
    state === "needs_reauth" ? t("workspaceMcp.state.needs_reauth") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const ABOVE = {
  allow: "toolPermission.above.allow",
  ask: "toolPermission.above.ask",
  block: "toolPermission.above.block",
} as const;

/** The agent's tools, each no looser than the workspace has it. */
const ruledTools = (
  t: Translate,
  { tools }: AgentWorkspaceMcpServer,
): RuledTool[] =>
  tools.map((tool) => {
    const above = tool.workspace_permission;
    const fresh = tool.off !== undefined;
    return {
      name: tool.name,
      description: tool.description,
      read_only: tool.read_only,
      permission: tool.permission,
      floor: above,
      fresh,
      notes: [
        // The group of new ones says it of them all.
        ...(!fresh && (above === "block" || tool.permission !== above)
          ? [t(ABOVE[above])]
          : []),
        ...toolNotes(t, tool),
      ],
    };
  });

function Server({
  agent,
  server,
  mcp,
}: {
  readonly agent: Agent;
  readonly server: AgentWorkspaceMcpServer;
  readonly mcp: AgentMcp;
}) {
  const { t } = useI18n();
  const manages = useManagesAgent();
  const managesWorkspace = useHasPermission("workspace.manage");
  const rules = useAllowRules({
    kind: "agent",
    id: agent.id,
    settingsId: agent.active_settings_id,
  });
  const permissions = useAgentToolPermissions(agent.id, server.server_id, mcp);
  const actions = useAgentConnection({
    agentId: agent.id,
    server,
    onServers: mcp.keep,
    onRefused: () => void mcp.servers.refetch(),
    onOutcome: mcp.setOutcome,
  });
  const name = mcpServerTitle(server);
  const drive = isGoogleDrive(server);
  const own = server.agent_connection;
  // A server that takes no credential has no account to give the agent.
  const takesOwn =
    own !== undefined && own.allowed && own.accepted_auth_kinds.length > 0;
  const connected = own?.state === "active";
  const read = manages && connected ? actions.readTools : undefined;
  const busy = actions.busy || mcp.toggle.isPending || permissions.isPending;
  const noTools = noToolsText(t, server);
  return (
    <>
      <PageHeadPart at="actions">
        {/* The switch is named after its server. */}
        <span
          aria-hidden="true"
          className="text-control text-foreground leading-5"
        >
          {t("agentWorkspaceMcp.column.on")}
        </span>
        <ServerSwitch server={server} toggle={mcp.toggle} />
      </PageHeadPart>
      {managesWorkspace ? (
        <PageHeadPart at="description">
          <MoreLink asChild>
            <Link
              to="/settings/workspace/mcp-servers/$serverId"
              params={{ serverId: server.server_id }}
            >
              {t("agentWorkspaceMcp.ownSettings", { name })}
            </Link>
          </MoreLink>
        </PageHeadPart>
      ) : null}
      <ConnectionPage
        appFirst
        status={
          <div className={CONNECTION_STATUS}>
            <OutcomeLine outcome={mcp.outcome} live />
            {server.on && server.session_left_out ? (
              <ServerAlert tone="amber">
                {t(MCP_LEFT_OUT_MESSAGE[server.session_left_out])}
              </ServerAlert>
            ) : null}
            {own?.state === "needs_reauth" ? (
              <Alert variant="amber">
                <AlertTitle>
                  {drive || own.reauth_reason === null
                    ? t(
                        drive
                          ? "drive.agentAccount.again"
                          : "workspaceMcp.state.needs_reauth",
                      )
                    : t(`workspaceMcp.reauth.${own.reauth_reason}`)}
                </AlertTitle>
                <AlertDescription>
                  {t(
                    drive
                      ? "drive.agentAccount.againBody"
                      : "agentMcpConnection.again",
                  )}
                </AlertDescription>
              </Alert>
            ) : null}
            {takesOwn &&
            !drive &&
            own.sign_in_ready === false &&
            own.accepted_auth_kinds.includes("oauth") ? (
              <Text variant="sub">{t("workspaceMcp.signInNotReady")}</Text>
            ) : null}
            <McpToolChangesNotice
              unread={own?.tools_unread}
              changes={actions.toolChanges}
              busy={busy}
              onRead={read}
            />
          </div>
        }
        app={{
          id: "mcp-connection",
          title: "workspaceMcp.connection",
          body: (
            <ConnectionSection
              badge={
                server.unchecked ? (
                  <Badge variant="amber">
                    {t("workspaceMcp.unchecked.check")}
                  </Badge>
                ) : (
                  <McpStateBadge state={standingState(server)} />
                )
              }
              description={
                own === undefined || own.accepted_auth_kinds.length === 0
                  ? undefined
                  : t(
                      own.allowed
                        ? "agentMcpConnection.use"
                        : "agentMcpConnection.notTaken",
                    )
              }
              rows={
                <>
                  <SettingRow
                    title={t("agentMcpConnection.workspaceAccount")}
                    description={workspaceAccountText(t, server)}
                    describesValue
                  />
                  {takesOwn ? (
                    <AgentAccountRow
                      connection={own}
                      actions={actions}
                      manages={manages}
                    />
                  ) : null}
                  {drive && takesOwn && manages && connected ? (
                    <>
                      <DriveFolder
                        serverId={server.server_id}
                        subject={{ kind: "agent", agentId: agent.id }}
                        connectedAt={own.connected_at}
                        onOutcome={mcp.setOutcome}
                      />
                      <DriveSlidesOff tools={server.tools} />
                    </>
                  ) : null}
                </>
              }
            />
          ),
        }}
        target={{
          id: "mcp-tools",
          title: "toolPermission.title",
          body: (
            <ConnectionSection
              description={[
                t("toolPermission.stricterOnly"),
                rules.data?.applies === false
                  ? t("toolPermission.otherModel")
                  : null,
              ]
                .filter(Boolean)
                .join(" ")}
              actions={
                // The notice above asks for it once the tools changed.
                read && !own?.tools_unread ? (
                  <RowAction
                    disabled={busy}
                    aria-label={t("agentMcpConnection.refreshFor", { name })}
                    onClick={read}
                  >
                    {t("workspaceMcp.refresh")}
                  </RowAction>
                ) : null
              }
            >
              {server.unchecked || server.tools.length === 0 ? (
                <EmptyState
                  framed
                  title={noTools ?? t("workspaceMcp.unchecked.toolsUnread")}
                />
              ) : (
                <ToolPermissions
                  tools={ruledTools(t, server)}
                  scope="agent"
                  locked={!manages}
                  busy={busy}
                  save={permissions}
                />
              )}
            </ConnectionSection>
          ),
        }}
        danger={
          takesOwn &&
          manages &&
          own.state !== "none" && {
            id: "mcp-danger",
            body: (
              <DangerZoneRow
                title={t("agentMcpConnection.disconnect")}
                actionName={t("agentMcpConnection.disconnectFor", { name })}
                description={t("agentMcpConnection.disconnectRow")}
                actionLabel={t("workspaceMcp.disconnect")}
                disabled={busy}
                onAction={() => actions.ask("disconnect")}
              />
            ),
          }
        }
      />
      {takesOwn ? (
        <AgentConnectionWindows connection={own} actions={actions} />
      ) : null}
    </>
  );
}
