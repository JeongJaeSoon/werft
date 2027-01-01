import { describe, expect, test } from "bun:test";
import { type AgentGitHub, GITHUB_MCP_FIXED_TOOLS } from "@werft-ai/contracts";
import { verifyBuiltinMcpGrant } from "../../action/github/github-mcp-server.ts";
import type { GitHubMcpSessionState } from "../../github/ports/github-mcp.ts";
import { createBuiltinMcpEgress } from "./builtin-mcp-egress.ts";
import {
  GITHUB_MCP_UPSTREAM_PATH,
  githubMcpEgress,
} from "./github-mcp-egress.ts";

const KEY = new Uint8Array(32).fill(3);
const NOW = 5_000;
const fenced = { sessionId: "sess-1", attemptId: "att-1" };
const settings: AgentGitHub = {
  repositories: ["app"],
  features: {
    workflows: false,
    actions: false,
    checks: false,
    issues: false,
    review: true,
  },
  actions_allow: [],
};
const state: GitHubMcpSessionState = {
  ownerId: "owner-a",
  agentId: "agent-1",
  releaseId: "rel-1",
  source: "release",
  github: settings,
  enabled: true,
  actor: {
    principal: { kind: "api_key", id: "key-1" },
    actor_user_id: null,
    agent_id: "agent-1",
  },
  readsOnly: false,
  neverMerges: false,
  requesterRefusal: null,
  turnId: "7",
};
const call = (tool: string | null, method: string | null = "tools/call") => ({
  server: "github",
  rpc: { method, tool },
  regrant: false,
});

function egress(current: Partial<GitHubMcpSessionState> | null = {}) {
  return createBuiltinMcpEgress(
    githubMcpEgress({
      store: {
        sessionState: async () =>
          current === null ? null : { ...state, ...current },
      },
      grantKey: async () => KEY,
      now: () => NOW,
    }),
  );
}

describe("the github MCP route's decision", () => {
  test("grants the authorizer's own route with a grant for the fenced session", async () => {
    const decision = await egress()(fenced, call("submit_review"));
    expect(decision.kind).toBe("granted");
    if (decision.kind !== "granted") return;
    expect(decision.upstream.url).toBe(GITHUB_MCP_UPSTREAM_PATH);
    const [[name, value] = ["", ""]] = decision.upstream.headers;
    expect(name).toBe("authorization");
    expect(
      verifyBuiltinMcpGrant(KEY, value.replace(/^Bearer /, ""), NOW),
    ).toEqual(fenced);
  });

  test("grants the handshake and a GET or DELETE", async () => {
    for (const request of [
      call(null, "initialize"),
      call(null, "tools/list"),
      call(null, "notifications/initialized"),
      call(null, null),
    ]) {
      expect((await egress()(fenced, request)).kind).toBe("granted");
    }
  });

  test("refuses a tool of a feature the release turned off", async () => {
    expect(await egress()(fenced, call("dispatch_workflow"))).toMatchObject({
      kind: "refused",
      status: 403,
      code: "FORBIDDEN",
    });
    expect(await egress()(fenced, call(null))).toMatchObject({
      kind: "refused",
    });
  });

  test("under the agent's settings passes every fixed tool on, switch off or feature off: the server refuses each call", async () => {
    for (const current of [
      { source: "agent" as const },
      { source: "agent" as const, enabled: false },
    ]) {
      for (const tool of GITHUB_MCP_FIXED_TOOLS) {
        expect((await egress(current)(fenced, call(tool))).kind).toBe(
          "granted",
        );
      }
      expect(await egress(current)(fenced, call("not_a_tool"))).toMatchObject({
        kind: "refused",
        status: 403,
      });
    }
  });

  test("refuses a method outside the tool surface", async () => {
    expect(await egress()(fenced, call(null, "resources/list"))).toMatchObject({
      kind: "refused",
      status: 403,
    });
  });

  test("refuses every exchange once the switch is off, the release carries no GitHub, or no one started the session", async () => {
    for (const current of [
      { enabled: false },
      { github: null },
      { actor: null },
      null,
    ]) {
      expect(
        await egress(current)(fenced, call(null, "initialize")),
      ).toMatchObject({ kind: "refused", status: 403 });
    }
  });
});
