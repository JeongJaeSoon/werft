import { describe, expect, test } from "bun:test";
import { putAgentWorkspaceMcpServersRequestSchema } from "../api/workspace-mcp.ts";
import {
  runtimeConfigSchema,
  workerCapabilitiesSchema,
} from "../worker-protocol/index.ts";
import {
  LEGACY_WORKER_MCP_SERVERS,
  SESSION_WORKSPACE_MCP_SERVERS_MAX,
} from "./agents.ts";
import { workspaceMcpStartSchema } from "./session-extensions.ts";

const id = (i: number) =>
  `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

const snapshot = (count: number) => ({
  servers: Array.from({ length: count }, (_, i) => ({
    id: id(i),
    name: `s${i}`,
    url: `https://s${i}.example.com/mcp`,
    tools: [`mcp__s${i}__read`],
  })),
});

const claimServers = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `s${i}`,
    endpoint: `https://egress.invalid/mcp/s${i}`,
    binding: `sha256:${"0".repeat(64)}`,
    access: { kind: "egress_token", token: "wet_mcp_test" },
  }));

describe("more workspace servers than a reader before the size guard takes", () => {
  const over = LEGACY_WORKER_MCP_SERVERS + 1;

  test("a session snapshot of them reads whole: servers are not counted", () => {
    expect(workspaceMcpStartSchema.parse(snapshot(over)).servers).toHaveLength(
      over,
    );
    expect(
      workspaceMcpStartSchema.parse(
        snapshot(SESSION_WORKSPACE_MCP_SERVERS_MAX + 1),
      ).servers,
    ).toHaveLength(SESSION_WORKSPACE_MCP_SERVERS_MAX + 1);
  });

  test("a snapshot names the servers left out; a reader drops a list it cannot read, not the snapshot", () => {
    const leftOut = [
      { id: id(9), name: "s9", tools: 3, reason: "session_full" as const },
    ];
    expect(
      workspaceMcpStartSchema.parse({ ...snapshot(1), left_out: leftOut })
        .left_out,
    ).toEqual(leftOut);
    const read = workspaceMcpStartSchema.parse({
      ...snapshot(1),
      left_out: [{ ...leftOut[0], reason: "a reason from a later release" }],
    });
    expect(read.servers).toHaveLength(1);
    expect(read.left_out).toBeUndefined();
  });

  test("a claim with them and the built-in servers parses", () => {
    const servers = runtimeConfigSchema.shape.mcp_servers;
    expect(servers.parse(claimServers(over + 2))).toHaveLength(over + 2);
    expect(servers.parse(claimServers(302))).toHaveLength(302);
  });

  test("a claim tells the servers left out only when there are some", () => {
    const leftOut = runtimeConfigSchema.shape.workspace_mcp_left_out;
    expect(
      leftOut.parse([
        { id: id(1), name: "s1", tools: 300, reason: "server_too_large" },
      ]),
    ).toHaveLength(1);
    expect(leftOut.safeParse([]).success).toBe(false);
    expect(leftOut.parse(undefined)).toBeUndefined();
  });

  test("a snapshot whose servers to sign in to cannot be read keeps its servers", () => {
    const start = { ...snapshot(1), sign_in_again: [{ name: "s1" }] };
    expect(workspaceMcpStartSchema.parse(start)).toEqual({
      ...snapshot(1),
      sign_in_again: undefined,
    });
  });

  test("an agent saves servers without a count", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, i) => id(i));
    expect(
      putAgentWorkspaceMcpServersRequestSchema.safeParse({
        server_ids: ids(300),
      }).success,
    ).toBe(true);
  });

  test("a worker announces that it takes them with workspace_mcp_wide", () => {
    expect(
      workerCapabilitiesSchema.parse({
        workspace_mcp: true,
        workspace_mcp_wide: true,
      }),
    ).toEqual({ workspace_mcp: true, workspace_mcp_wide: true });
    expect(
      workerCapabilitiesSchema.safeParse({ workspace_mcp_wide: false }).success,
    ).toBe(false);
  });

  test("a worker announces that it takes servers in order, with some left out, with workspace_mcp_ordered", () => {
    expect(
      workerCapabilitiesSchema.parse({ workspace_mcp_ordered: true }),
    ).toEqual({ workspace_mcp_ordered: true });
    expect(
      workerCapabilitiesSchema.safeParse({ workspace_mcp_ordered: false })
        .success,
    ).toBe(false);
  });
});
