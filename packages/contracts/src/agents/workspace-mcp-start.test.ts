import { describe, expect, test } from "bun:test";
import {
  putAgentWorkspaceMcpServersRequestSchema,
  WORKSPACE_MCP_SERVERS_MAX,
} from "../api/workspace-mcp.ts";
import {
  runtimeConfigSchema,
  workerCapabilitiesSchema,
} from "../worker-protocol/index.ts";
import {
  AGENT_WORKSPACE_MCP_SERVERS_MAX,
  SESSION_WORKSPACE_MCP_SERVERS_MAX,
  workspaceMcpStartSchema,
} from "./agents.ts";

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
  const over = AGENT_WORKSPACE_MCP_SERVERS_MAX + 1;

  test("a session snapshot of them reads whole, up to the size guard", () => {
    expect(workspaceMcpStartSchema.parse(snapshot(over)).servers).toHaveLength(
      over,
    );
    expect(
      workspaceMcpStartSchema.safeParse(
        snapshot(SESSION_WORKSPACE_MCP_SERVERS_MAX),
      ).success,
    ).toBe(true);
    expect(
      workspaceMcpStartSchema.safeParse(
        snapshot(SESSION_WORKSPACE_MCP_SERVERS_MAX + 1),
      ).success,
    ).toBe(false);
  });

  test("a claim with them and the built-in servers parses", () => {
    const servers = runtimeConfigSchema.shape.mcp_servers;
    expect(servers.parse(claimServers(over + 2))).toHaveLength(over + 2);
  });

  test("an agent saves every server its workspace may hold, and no more", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, i) => id(i));
    expect(
      putAgentWorkspaceMcpServersRequestSchema.safeParse({
        server_ids: ids(WORKSPACE_MCP_SERVERS_MAX),
      }).success,
    ).toBe(true);
    expect(
      putAgentWorkspaceMcpServersRequestSchema.safeParse({
        server_ids: ids(WORKSPACE_MCP_SERVERS_MAX + 1),
      }).success,
    ).toBe(false);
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
});
