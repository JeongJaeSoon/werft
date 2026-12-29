import {
  type McpConnectionAccount,
  type PersonalMcpConnection,
  WORKSPACE_MCP_UNLISTABLE_HINTS,
  type WorkspaceMcpServer,
} from "@werft-ai/contracts";
import {
  type WorkspaceMcpToolRules,
  workspaceMcpToolBlocker,
} from "../../catalog/index.ts";
import {
  droppedToolAllows,
  type ListedWorkspaceMcpTool,
  toolListIsWhole,
  type WorkspaceMcpServerRecord,
} from "../ports/workspace-mcp-store.ts";
import { iconView } from "./server-icon.ts";
import { whyNoSessionCarries } from "./session-extension-order.ts";

/** The account a connection is of, where the server said. */
export const accountView = ({
  account,
}: WorkspaceMcpServerRecord["connection"]): {
  account?: McpConnectionAccount;
} =>
  account === null
    ? {}
    : { account: { email: account.email, service_account: account.service } };

/**
 * Whether someone can sign in now: a server that only signs in with OAuth
 * needs a client, set by an owner or registered on the first sign-in.
 */
export const signInReady = ({
  acceptedAuthKinds,
  oauth,
}: WorkspaceMcpServerRecord): boolean =>
  acceptedAuthKinds.includes("bearer") ||
  (oauth !== null &&
    (oauth.client !== null || oauth.registrationEndpoint !== null));

const person = (value: { userId: string; displayName: string } | null) =>
  value === null
    ? null
    : { user_id: value.userId, display_name: value.displayName };

/** A server's tool rules as the shared decision reads them. */
export function workspaceMcpToolRulesOf(
  record: Pick<
    WorkspaceMcpServerRecord,
    "toolDefault" | "toolsReadOnly" | "toolChoices"
  >,
): WorkspaceMcpToolRules {
  return {
    toolDefault: record.toolDefault,
    readOnly: record.toolsReadOnly,
    choices: record.toolChoices,
  };
}

/** A default a later release stored lets as much through as `read_only`. */
export const toolDefaultView = (value: string) =>
  value === "allow_all" ? "allow_all" : "read_only";

const unlistableView = (
  value: WorkspaceMcpServerRecord["toolsUnlistable"],
): WorkspaceMcpServer["tools_unlistable"] => {
  const hint = WORKSPACE_MCP_UNLISTABLE_HINTS.find(
    (known) => known === value?.hint,
  );
  return value === null || hint === undefined
    ? null
    : { tool: value.tool, hint, value: value.value };
};

function toolView(
  record: WorkspaceMcpServerRecord,
  tool: ListedWorkspaceMcpTool,
): WorkspaceMcpServer["tools"][number] {
  const choice = Object.hasOwn(record.toolChoices, tool.name)
    ? record.toolChoices[tool.name]
    : undefined;
  const rules = {
    ...workspaceMcpToolRulesOf(record),
    readOnly: tool.readOnly ? [tool.name] : [],
  };
  return {
    name: tool.name,
    description: tool.description,
    read_only: tool.readOnly,
    choice:
      choice === undefined ? null : choice === "allow" ? "allow" : "block",
    allowed: workspaceMcpToolBlocker(rules, tool.name, []) === null,
  };
}

export function workspaceMcpServerViewOf(
  record: WorkspaceMcpServerRecord,
  redirectUri: string | null,
): WorkspaceMcpServer {
  const { oauth, connection } = record;
  return {
    id: record.id,
    name: record.name,
    url: record.url,
    ...iconView(record),
    auth_kind: record.authKind,
    accepted_auth_kinds: record.acceptedAuthKinds,
    connection_layers: record.connectionLayers,
    redirect_uri: record.acceptedAuthKinds.includes("oauth")
      ? redirectUri
      : null,
    oauth:
      oauth === null
        ? null
        : {
            issuer: oauth.issuer,
            scope: oauth.scope,
            client_registration: oauth.client?.registration ?? null,
            client_id: oauth.client?.clientId ?? null,
            has_client_secret: record.hasClientSecret,
            dcr_supported: oauth.registrationEndpoint !== null,
          },
    bearer: record.authKind === "bearer" ? { last4: record.bearerLast4 } : null,
    connection: {
      state: connection.state,
      reauth_reason: connection.reauthReason,
      connected_by: person(connection.connectedBy),
      connected_at: connection.connectedAt?.toISOString() ?? null,
      granted_scope: connection.grantedScope,
      access_expires_at: connection.accessExpiresAt?.toISOString() ?? null,
      ...accountView(connection),
    },
    tool_default: toolDefaultView(record.toolDefault),
    tools: [
      ...record.tools.map((tool) =>
        toolView(record, {
          ...tool,
          readOnly: record.toolsReadOnly.includes(tool.name),
        }),
      ),
      ...record.agentTools.map((tool) => ({
        ...toolView(record, tool),
        agent_account_only: true as const,
      })),
    ],
    ...droppedAllowsView(record),
    tools_skipped: record.toolsSkipped,
    tools_read_at: record.toolsReadAt?.toISOString() ?? null,
    ...sessionLeftOutView({
      entry: {
        id: record.id,
        name: record.name,
        url: record.url,
        // The most a session may get of it: what the workspace allows.
        tools: record.tools
          .filter(
            (tool) =>
              workspaceMcpToolBlocker(
                workspaceMcpToolRulesOf(record),
                tool.name,
                [],
              ) === null,
          )
          .map((tool) => `mcp__${record.name}__${tool.name}`),
      },
      toolsIncomplete: record.toolsIncomplete,
    }),
    tools_unlistable: unlistableView(record.toolsUnlistable),
    default_install: record.defaultInstall,
    ...(record.network === "unchecked" ? { unchecked: true } : {}),
    created_by: person(record.createdBy),
    created_at: record.createdAt.toISOString(),
  };
}

function droppedAllowsView(
  record: WorkspaceMcpServerRecord,
): Pick<WorkspaceMcpServer, "tool_allows_dropped"> {
  const names = droppedToolAllows({
    listed: new Set(
      [...record.tools, ...record.agentTools].map((tool) => tool.name),
    ),
    whole: toolListIsWhole(record, record.connection) && record.agentToolsWhole,
    stored: record.toolChoices,
  });
  return names.length === 0 ? {} : { tool_allows_dropped: names };
}

function sessionLeftOutView(
  server: Parameters<typeof whyNoSessionCarries>[0],
): Pick<WorkspaceMcpServer, "session_left_out"> {
  const why = whyNoSessionCarries(server);
  return why === null ? {} : { session_left_out: why };
}

/** How many tools the server lists to the connection `record` was read with. */
export const heldToolCount = ({ connection }: WorkspaceMcpServerRecord) =>
  connection.toolList?.tools.length ?? null;

/** A server read with a person's own connection, as that person sees it. */
export function personalMcpConnectionViewOf(
  record: WorkspaceMcpServerRecord,
  unusable: PersonalMcpConnection["unusable"] | null = null,
): PersonalMcpConnection {
  const { connection } = record;
  // A row left by a disconnect still names the kind it had.
  const authKind = connection.state === "none" ? null : connection.authKind;
  return {
    server_id: record.id,
    name: record.name,
    ...iconView(record),
    accepted_auth_kinds: record.acceptedAuthKinds,
    connection: {
      state: connection.state,
      auth_kind: authKind,
      reauth_reason: connection.reauthReason,
      connected_at: connection.connectedAt?.toISOString() ?? null,
      granted_scope: connection.grantedScope,
      access_expires_at: connection.accessExpiresAt?.toISOString() ?? null,
      ...accountView(connection),
    },
    sign_in_ready: signInReady(record),
    tool_count: heldToolCount(record),
    bearer_last4: authKind === "bearer" ? record.bearerLast4 : null,
    ...(unusable ? { unusable } : {}),
  };
}
