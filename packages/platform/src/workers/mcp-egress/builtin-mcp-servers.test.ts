import { describe, expect, test } from "bun:test";
import { GITHUB_MCP_SERVER, WERFT_MCP_SERVER } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  GITHUB_MCP_ENDPOINT,
  type SessionWorkspaceMcp,
  WERFT_MCP_ENDPOINT,
} from "../../catalog/index.ts";
import { attachedMcpServers } from "../../extensions/index.ts";
import {
  type BuiltinMcpServer,
  builtinMcpServers,
  createMcpEgressRoute,
  type McpClaimSession,
  type McpClaimWorker,
  sessionAttachmentsOf,
} from "./builtin-mcp-servers.ts";
import { GITHUB_MCP_UPSTREAM_PATH } from "./github-mcp-egress.ts";
import type { McpEgressDecision } from "./mcp-egress.ts";
import { WERFT_MCP_UPSTREAM_PATH } from "./werft-mcp-egress.ts";

const KEY = async () => new Uint8Array(32).fill(5);
const fenced = { sessionId: "sess-1", attemptId: "att-1" };
const request = (server: string) => ({
  server,
  rpc: { method: "tools/call", tool: "read" },
  regrant: false,
});
const workspace = (name: string): SessionWorkspaceMcp => ({
  releaseId: "rel-1",
  serverId: `ws-${name}`,
  name,
  url: `https://${name}.example.test/mcp`,
  tools: [`mcp__${name}__read`],
});
const session: McpClaimSession = {
  workspaceMcp: [workspace("docs"), workspace(WERFT_MCP_SERVER)],
  githubMcp: { releaseId: "rel-1", tools: ["mcp__github__get_file"] },
};
const worker = { trust: false, werft: true };
const claimedMcpServers = (
  list: readonly BuiltinMcpServer[],
  pinned: McpClaimSession,
  by: McpClaimWorker,
) => attachedMcpServers(sessionAttachmentsOf(list, pinned, by), "claimed");
const claimedFingerprintedMcp = (
  list: readonly BuiltinMcpServer[],
  pinned: McpClaimSession,
  by: McpClaimWorker,
) =>
  attachedMcpServers(sessionAttachmentsOf(list, pinned, by), "fingerprinted");

// A built-in server added by one line, with its own server code.
const extra: BuiltinMcpServer = {
  name: "extra",
  fingerprinted: false,
  claim: () => ({
    name: "extra",
    endpoint: "https://builtin.invalid/mcp/extra",
    binding: "extra-binding",
    tools: [],
    platform: true,
  }),
  egress: {
    upstreamPath: "/mcp/extra",
    judge: async () => ({
      kind: "rule",
      rule: { methods: ["tools/call"], tools: ["mcp__extra__read"] },
      toolRefused: {
        message: "extra refuses",
        agent: agentError("MCP_TOOL_NOT_ALLOWED"),
      },
    }),
    grantKey: KEY,
  },
};

function route(builtin: readonly BuiltinMcpServer[]) {
  const asked: string[] = [];
  const decide = createMcpEgressRoute({
    builtin,
    workspace: async (_fenced, req) => {
      asked.push(`workspace:${req.server}`);
      return req.server === "docs"
        ? { kind: "unavailable", reasonCode: "ws", message: "ws" }
        : null;
    },
    retired: async (_fenced, req): Promise<McpEgressDecision> => {
      asked.push(`retired:${req.server}`);
      return {
        kind: "refused",
        status: 403,
        code: "FORBIDDEN",
        message: "retired",
      };
    },
  });
  return { decide, asked };
}

test("the tools a person is asked about are named to a worker that takes them, and to no other", () => {
  const asks = ["mcp__docs__write"];
  const asking = { workspaceMcp: [{ ...workspace("docs"), asks }] };
  const named = (by: McpClaimWorker) =>
    claimedMcpServers([], asking, by).map((server) => server.asks);
  expect(named({ ...worker, asks: true })).toEqual([asks]);
  expect(named({ ...worker, asks: false })).toEqual([undefined]);
  expect(named(worker)).toEqual([undefined]);
});

describe("the built-in MCP server list", () => {
  test("each built-in server's route, upstream and endpoint are made from its name as before", () => {
    expect(GITHUB_MCP_UPSTREAM_PATH).toBe("/mcp/github");
    expect(WERFT_MCP_UPSTREAM_PATH).toBe("/mcp/werft");
    expect(GITHUB_MCP_ENDPOINT).toBe("https://builtin.invalid/mcp/github");
    expect(WERFT_MCP_ENDPOINT).toBe("https://builtin.invalid/mcp/werft");
  });

  test("a server added to the list is routed to its own decision and claimed, with nothing else changed", async () => {
    const list = [
      ...builtinMcpServers({ werft: { grantKey: KEY, tools: ["about"] } }),
      extra,
    ];
    const { decide, asked } = route(list);
    const decision = await decide(fenced, request("extra"));
    expect(decision?.kind === "granted" && decision.upstream.url).toBe(
      "/mcp/extra",
    );
    expect(asked).toEqual([]);
    expect(
      claimedMcpServers(list, session, worker).map((server) => server.name),
    ).toEqual(["docs", GITHUB_MCP_SERVER, WERFT_MCP_SERVER, "extra"]);
    expect(
      await decide(fenced, { ...request("extra"), part: "docs" }),
    ).toMatchObject({ kind: "refused", code: "FORBIDDEN" });
  });

  test("a claim names the workspace servers, then github, then werft last; a workspace server named werft is left out", () => {
    const list = builtinMcpServers({});
    expect(
      claimedMcpServers(list, session, worker).map((server) => server.name),
    ).toEqual(["docs", GITHUB_MCP_SERVER, WERFT_MCP_SERVER]);
    expect(
      claimedMcpServers(list, session, { trust: false, werft: false }).map(
        (server) => server.name,
      ),
    ).toEqual(["docs", GITHUB_MCP_SERVER]);
    // The servers in the fingerprint keep the squatted name for the restore
    // configs to judge, and never name werft's own entry.
    expect(
      claimedFingerprintedMcp(list, session, worker).map(
        (server) => server.name,
      ),
    ).toEqual(["docs", WERFT_MCP_SERVER, GITHUB_MCP_SERVER]);
    expect(
      claimedFingerprintedMcp(list, session, worker).find(
        (server) => server.name === WERFT_MCP_SERVER,
      )?.binding,
    ).not.toBe(
      claimedMcpServers(list, session, worker).find(
        (server) => server.name === WERFT_MCP_SERVER,
      )?.binding,
    );
  });

  test("a built-in name never reaches a workspace server's decision, served here or not", async () => {
    const { decide, asked } = route(builtinMcpServers({}));
    expect(await decide(fenced, request(GITHUB_MCP_SERVER))).toBeNull();
    expect(await decide(fenced, request(WERFT_MCP_SERVER))).toBeNull();
    expect(asked).toEqual([]);
    expect((await decide(fenced, request("docs")))?.kind).toBe("unavailable");
    expect((await decide(fenced, request("gone")))?.kind).toBe("refused");
    expect(asked).toEqual(["workspace:docs", "workspace:gone", "retired:gone"]);
  });
});
