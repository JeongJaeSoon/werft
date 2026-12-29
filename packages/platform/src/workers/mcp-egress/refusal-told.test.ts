import { describe, expect, test } from "bun:test";
import {
  type McpRefusedResult,
  mcpRefusalTold,
  mcpRefusedForAccount,
} from "./refusal-told.ts";

const result = (of: Record<string, unknown>) =>
  ({
    attempt_id: "att-1",
    agent_id: "agent-1",
    release_id: "release-1",
    server_id: "linear",
    workspace_server_id: "server-1",
    tool: "create_issue",
    ...of,
  }) as unknown as McpRefusedResult;
const on = (connection_owner: string, connection_auth_kind = "bearer") => ({
  connection_owner,
  connection_auth_kind,
});
const upstream = (status: 401 | 403) => ({
  method: "tools/call",
  upstream_status: status,
  reason: status === 401 ? "mcp_server_unauthorized" : "mcp_server_forbidden",
});
const server = "linear";

describe("what the person who asked is told of a refused MCP call", () => {
  test.each([
    // A sign-in not taken is a connection that ended, whoever found out.
    [
      { ...upstream(401), ...on("user") },
      { server, reason: "reconnect", account: "own" },
    ],
    [
      { ...upstream(401), ...on("agent") },
      { server, reason: "reconnect", account: "agent" },
    ],
    [
      { reason: "oauth_needs_reauth", ...on("workspace") },
      { server, reason: "reconnect", account: "workspace" },
    ],
    [
      { reason: "credential_unavailable", ...on("agent") },
      { server, reason: "reconnect", account: "agent" },
    ],
    // Only a 403 is about what the account may do.
    [
      { ...upstream(403), ...on("user") },
      { server, reason: "forbidden", account: "own" },
    ],
    [
      { ...upstream(403), ...on("workspace") },
      { server, reason: "forbidden", account: "workspace" },
    ],
    [
      { ...upstream(403), ...on("workspace", "none") },
      { server, reason: "unavailable" },
    ],
    [{ reason: "credential_unavailable" }, { server, reason: "not_connected" }],
    [
      { reason: "credential_unavailable", ...on("workspace", "none") },
      { server, reason: "unavailable" },
    ],
    [
      { reason: "tool_not_allowed", blocked_by: "workspace" },
      { server, reason: "blocked" },
    ],
    [
      { reason: "workspace_server_unavailable" },
      { server, reason: "unavailable" },
    ],
    [{ reason: "address_not_allowed" }, { server, reason: "unavailable" }],
    [{ reason: "egress_proxy_outdated" }, { server, reason: "unavailable" }],
  ] as const)("%j is %j", (of, told) => {
    expect(mcpRefusalTold(result(of), true)).toEqual(told);
  });

  test("a server that takes no person's account asks for none to be connected", () => {
    expect(
      mcpRefusalTold(result({ reason: "credential_unavailable" }), false),
    ).toEqual({ server, reason: "no_account" });
  });

  test("a call only the agent's own account would do for says what would have it used, whoever's the server takes", () => {
    for (const agent_account_todo of ["new_session", "new_key"] as const) {
      for (const takesOwn of [true, false]) {
        expect(
          mcpRefusalTold(
            result({ reason: "credential_unavailable", agent_account_todo }),
            takesOwn,
          ),
        ).toEqual({ server, reason: agent_account_todo });
      }
    }
  });

  test.each([
    // Connecting and listing tools, which every session does.
    { ...upstream(401), ...on("user"), method: "initialize", tool: null },
    // The turn's answer says these, or they are the model's own mistake.
    { reason: "mcp_place_external" },
    { reason: "mcp_place_unconfirmed" },
    { reason: "attempt_outside_requester" },
    { reason: "session_outside_requester" },
    { reason: "attempt_no_turn" },
    { reason: "method_not_routed" },
    { reason: "tool_not_allowed" },
    { reason: "more_refusals" },
  ])("%j says nothing to them", (of) => {
    expect(mcpRefusalTold(result(of), true)).toBeNull();
  });

  test("a refusal that names no tool called says nothing to them", () => {
    const { tool: _, ...connecting } = result({
      reason: "credential_unavailable",
    }) as { tool?: string };
    expect(mcpRefusalTold(connecting as McpRefusedResult, true)).toBeNull();
  });

  test("an account of their own might do what the server refused another, or what no account was there for", () => {
    expect(
      [
        { ...upstream(401), ...on("agent") },
        { ...upstream(403), ...on("workspace") },
        { reason: "credential_unavailable" },
        { reason: "credential_unavailable", ...on("agent") },
        { reason: "oauth_needs_reauth", ...on("agent") },
        { reason: "tool_not_allowed", blocked_by: "agent" },
        { ...upstream(403), method: "tools/list", tool: null },
      ].map((of) => mcpRefusedForAccount(result(of))),
    ).toEqual([true, true, true, false, false, false, false]);
  });
});
