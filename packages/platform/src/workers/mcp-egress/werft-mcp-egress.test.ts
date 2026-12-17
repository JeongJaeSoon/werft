import { describe, expect, test } from "bun:test";
import { verifyBuiltinMcpGrant } from "../../action/github/github-mcp-server.ts";
import { WERFT_MCP_METHODS } from "../../extensions/builtin/index.ts";
import {
  claimedWerftMcp,
  createWerftMcpEgress,
  WERFT_MCP_UPSTREAM_PATH,
} from "./werft-mcp-egress.ts";

const KEY = new Uint8Array(32).fill(3);
const NOW = 1_800_000_000_000;
const fenced = { sessionId: "session-1", attemptId: "att_1" };
const decide = createWerftMcpEgress({ grantKey: KEY, now: () => NOW });
const request = (method: string | null, tool: string | null = null) => ({
  server: "werft",
  rpc: { method, tool },
  regrant: false,
});

describe("the werft MCP route's decision", () => {
  test("grants every method the server answers with a grant for the fenced session, to the built-in path", async () => {
    for (const method of [
      ...WERFT_MCP_METHODS,
      "notifications/cancelled",
      null,
    ]) {
      const decision = await decide(fenced, request(method, "anything"));
      if (decision.kind !== "granted") throw new Error(`${method} refused`);
      expect(decision.upstream.url).toBe(WERFT_MCP_UPSTREAM_PATH);
      const [[name, value] = []] = decision.upstream.headers ?? [];
      expect(name).toBe("authorization");
      expect(
        verifyBuiltinMcpGrant(KEY, (value ?? "").replace(/^Bearer /, ""), NOW),
      ).toEqual(fenced);
    }
  });

  test("a grant signed with another key is not this server's", async () => {
    const decision = await decide(fenced, request("ping"));
    if (decision.kind !== "granted") throw new Error("refused");
    const [[, value] = []] = decision.upstream.headers ?? [];
    expect(
      verifyBuiltinMcpGrant(
        new Uint8Array(32).fill(4),
        (value ?? "").replace(/^Bearer /, ""),
        NOW,
      ),
    ).toBeNull();
  });

  // [Security] Read on every call: what the worker was claimed is not taken
  // for whether its session may post.
  describe("a judged tool", () => {
    const attached = "session-attached";
    const judging = createWerftMcpEgress({
      grantKey: KEY,
      now: () => NOW,
      judged: {
        tools: ["post_to_thread"],
        attached: async (sessionId) => sessionId === attached,
      },
    });

    test("is refused to a session attached to no thread", async () => {
      expect(
        await judging(fenced, request("tools/call", "post_to_thread")),
      ).toEqual({
        kind: "refused",
        status: 403,
        code: "FORBIDDEN",
        message: "This session is attached to no thread to post to",
      });
    });

    test("is granted to the session attached to a thread", async () => {
      const decision = await judging(
        { sessionId: attached, attemptId: "att_2" },
        request("tools/call", "post_to_thread"),
      );
      expect(decision.kind).toBe("granted");
    });

    test("leaves every other tool and method of the server open to any session", async () => {
      for (const [method, tool] of [
        ["tools/call", "get_status"],
        ["tools/list", null],
        ["resources/read", null],
      ] as const) {
        expect((await judging(fenced, request(method, tool))).kind).toBe(
          "granted",
        );
      }
    });
  });

  test("the claim's entry names a judged tool in its tool list, never among the trusted", () => {
    expect(claimedWerftMcp(["get_status"], ["post_to_thread"])).toMatchObject({
      tools: ["mcp__werft__post_to_thread"],
      trusted: ["mcp__werft__get_status"],
    });
    expect(claimedWerftMcp(["get_status"])).toMatchObject({
      tools: [],
      trusted: ["mcp__werft__get_status"],
    });
  });

  test("refuses a method the server does not answer", async () => {
    expect(await decide(fenced, request("logging/setLevel"))).toEqual({
      kind: "refused",
      status: 403,
      code: "FORBIDDEN",
      message: "JSON-RPC method logging/setLevel is not routed",
    });
  });
});
