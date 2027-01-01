import {
  completeWorkspaceMcpOAuthRequestSchema,
  disconnectPersonalMcpConnectionResponseSchema,
  personalMcpConnectionListSchema,
  personalMcpConnectionSchema,
  putWorkspaceMcpBearerTokenRequestSchema,
  startWorkspaceMcpOAuthResponseSchema,
  turnOnPersonalMcpToolsRequestSchema,
  workspaceMcpServerParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../../define.ts";
import {
  EXAMPLE_WORKSPACE_MCP_SERVER_ID,
  MCP_TOOL_CHANGES,
} from "../../shared.ts";

const EXAMPLE_PERSONAL_MCP_CONNECTION = {
  server_id: EXAMPLE_WORKSPACE_MCP_SERVER_ID,
  name: "tracker",
  accepted_auth_kinds: ["oauth", "bearer"],
  connection: {
    state: "active",
    auth_kind: "oauth",
    reauth_reason: null,
    connected_at: "2026-11-15T01:00:00.000Z",
    granted_scope: "read:issues",
    access_expires_at: "2026-11-15T02:00:00.000Z",
  },
  bearer_last4: null,
  tool_count: 12,
};

const PERSONAL_MCP_CALLERS =
  "Any member signed in to the console as a person, for their own connection only; never an API key.";

const PERSONAL_MCP_SERVER = `${PERSONAL_MCP_CALLERS} A server that no agent the caller may use has on answers 404, as a missing one does; when they connected it before, everything but its disconnect answers 400 \`no_agent\`.`;

export const personalMcpConnectionsApi = defineApi({
  listPersonalMcpConnections: {
    method: "get",
    path: "/v1/linked-accounts/mcp-servers",
    tag: "Linked accounts",
    summary: "The workspace's MCP servers with the caller's own connection",
    description: `${PERSONAL_MCP_CALLERS} The servers of the workspace that take people's own connections and that an agent the caller may use has on, with the caller's connection to each: never another person's, nor the workspace's. An owner is judged the same way. A server the caller connected stays listed when that is no longer so, with \`unusable\` saying why: its connection can then only be disconnected. \`accepted_auth_kinds\` names the ways in it takes (\`oauth\`, \`bearer\` or both) and \`connection.auth_kind\` the one the caller used. A server whose calls go without a credential, or whose \`connection_layers\` leave out \`user\`, is not listed. A connection is used in the caller's direct messages with an agent and in the sessions only they see, and nowhere else.`,
    auth: "session",
    success: {
      status: 200,
      schema: personalMcpConnectionListSchema,
      description: "The servers, each with the caller's connection.",
      example: { items: [EXAMPLE_PERSONAL_MCP_CONNECTION] },
    },
    errors: [401, 403],
  },
  putPersonalMcpBearerToken: {
    method: "put",
    path: "/v1/linked-accounts/mcp-servers/{id}/token",
    params: workspaceMcpServerParamsSchema,
    tag: "Linked accounts",
    summary: "Put in the caller's own static token for a server",
    description: `${PERSONAL_MCP_SERVER} For a server whose \`accepted_auth_kinds\` names \`bearer\`; another answers 400 \`not_bearer\`, and one that takes no person's connection 400 \`layer_off\`. Replaces the caller's own token or sign-in, and no one else's, then reads the server's tools with it. Writes a \`set_workspace_mcp_credential\` receipt with \`subject\` \`user:<id>\`, never the token.`,
    auth: "session",
    body: putWorkspaceMcpBearerTokenRequestSchema,
    requestExample: { token: "example-static-credential" },
    success: {
      status: 200,
      schema: personalMcpConnectionSchema,
      description: "The server with the caller's connection.",
      example: {
        ...EXAMPLE_PERSONAL_MCP_CONNECTION,
        connection: {
          ...EXAMPLE_PERSONAL_MCP_CONNECTION.connection,
          auth_kind: "bearer",
          granted_scope: null,
          access_expires_at: null,
        },
        bearer_last4: "tial",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  startPersonalMcpOAuth: {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/oauth/start",
    params: workspaceMcpServerParamsSchema,
    tag: "Linked accounts",
    summary: "Start connecting the caller's own account to a server",
    description: `${PERSONAL_MCP_SERVER} As the workspace's sign-in, with the same client and \`redirect_uri\`, but for the caller's own connection: the console's callback page finishes it with POST /v1/linked-accounts/mcp-servers/{id}/oauth/complete. Bound to the caller, it expires in 10 minutes. A server that takes no OAuth answers 400 \`not_oauth\`, one that takes no person's connection 400 \`layer_off\`. Needs \`CONSOLE_ORIGIN\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: startWorkspaceMcpOAuthResponseSchema,
      description:
        "Where to send the browser, and when the sign-in stops being accepted.",
      example: {
        authorization_url:
          "https://auth.example.com/authorize?response_type=code&client_id=werft-example-client",
        expires_at: "2026-11-15T01:10:00.000Z",
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  completePersonalMcpOAuth: {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/oauth/complete",
    params: workspaceMcpServerParamsSchema,
    tag: "Linked accounts",
    summary: "Finish connecting the caller's own account to a server",
    description: `${PERSONAL_MCP_SERVER} Only the caller's own sign-in in progress is finished, before it expires and while they are still a member; another person's, or the workspace's, answers 400 \`oauth_state_invalid\`. The tokens are stored for the caller alone and a \`connect_workspace_mcp_server\` receipt with \`subject\` \`user:<id>\` written.`,
    auth: "session",
    body: completeWorkspaceMcpOAuthRequestSchema,
    requestExample: { code: "example-code", state: "example-state" },
    success: {
      status: 200,
      schema: personalMcpConnectionSchema,
      description: "The server with the caller's connection.",
      example: EXAMPLE_PERSONAL_MCP_CONNECTION,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  refreshPersonalMcpTools: {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/tools/refresh",
    params: workspaceMcpServerParamsSchema,
    tag: "Linked accounts",
    summary: "Read a server's tools again with the caller's own connection",
    description: `${PERSONAL_MCP_SERVER} Lists the server's tools with the caller's stored credential, as connecting does. The list is the caller's alone: answers give its \`tool_count\`, and the names of the tools that changed or are off. ${MCP_TOOL_CHANGES} The receipt has the numbers and not the names. A server the caller has not connected answers 400.`,
    auth: "session",
    success: {
      status: 200,
      schema: personalMcpConnectionSchema,
      description: "The server with the caller's connection.",
      example: {
        ...EXAMPLE_PERSONAL_MCP_CONNECTION,
        tool_changes: {
          added: ["export_issues"],
          now_writes: [],
          now_reads: [],
          removed: ["old_search"],
        },
        tools_off: [
          { name: "export_issues", reason: "new", can_turn_on: true },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  turnOnPersonalMcpTools: {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/tools/turn-on",
    params: workspaceMcpServerParamsSchema,
    tag: "Linked accounts",
    summary: "Turn on tools that are off in the caller's own list",
    description: `${PERSONAL_MCP_SERVER} \`tools\` names tools of \`tools_off\` with \`can_turn_on: true\`; the others stay off. The workspace's rules still hold: a tool they block answers 400 \`tool_blocked\`, and a name that is not off in the caller's own list 400 \`tool_unknown\`. Either changes nothing. A session gets the tools from its next turn. Writes a \`set_workspace_mcp_tools\` receipt on the caller's connection with how many were turned on.`,
    auth: "session",
    body: turnOnPersonalMcpToolsRequestSchema,
    requestExample: { tools: ["export_issues"] },
    success: {
      status: 200,
      schema: personalMcpConnectionSchema,
      description: "Turned on; the server with the caller's connection.",
      example: EXAMPLE_PERSONAL_MCP_CONNECTION,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  disconnectPersonalMcpConnection: {
    method: "post",
    path: "/v1/linked-accounts/mcp-servers/{id}/disconnect",
    params: workspaceMcpServerParamsSchema,
    tag: "Linked accounts",
    summary: "Disconnect the caller's own account from a server",
    description: `${PERSONAL_MCP_SERVER} Deletes the caller's own stored tokens (a static token too) and asks the authorization server to revoke them (best effort; \`revoked\` null when there was nothing to revoke or no endpoint). No one else's connection is touched; an owner has no way to disconnect a member's, which goes when the member leaves the workspace. Writes a \`disconnect_workspace_mcp_server\` receipt with \`subject\` \`user:<id>\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: disconnectPersonalMcpConnectionResponseSchema,
      description:
        "The server with the caller's connection gone, and whether the revocation was accepted.",
      example: {
        connection: {
          ...EXAMPLE_PERSONAL_MCP_CONNECTION,
          connection: {
            state: "none",
            auth_kind: null,
            reauth_reason: null,
            connected_at: null,
            granted_scope: null,
            access_expires_at: null,
          },
        },
        revoked: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
});
