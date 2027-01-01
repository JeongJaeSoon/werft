import { describe, expect, test } from "bun:test";
import type { AgentGitHub } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { GitHubMcpSessionState } from "../../github/ports/github-mcp.ts";
import type {
  McpCallRefusalRecord,
  McpRefusalRecord,
  McpSessionState,
} from "../ports/mcp-egress.ts";
import {
  type BuiltinMcpAudit,
  createBuiltinMcpEgress,
} from "./builtin-mcp-egress.ts";
import { githubMcpEgress } from "./github-mcp-egress.ts";
import { werftMcpEgress } from "./werft-mcp-egress.ts";

const KEY = async () => new Uint8Array(32).fill(7);
const fenced = { sessionId: "sess-1", attemptId: "att-1" };
const subject: McpSessionState = {
  ownerId: "owner-a",
  agentId: "agent-1",
  releaseId: "rel-1",
  server: null,
  turnId: "3",
  actor: null,
};
const github: AgentGitHub = {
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
const githubState: GitHubMcpSessionState = {
  ownerId: "owner-a",
  agentId: "agent-1",
  releaseId: "rel-1",
  source: "release",
  github,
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
const rpc = (
  server: string,
  method: string | null,
  tool: string | null = null,
) => ({
  server,
  rpc: { method, tool },
  regrant: false,
});

function audit(
  options: {
    subject?: McpSessionState | null;
    readFails?: boolean;
    writeFails?: boolean;
  } = {},
) {
  const recorded: (McpRefusalRecord | McpCallRefusalRecord)[] = [];
  const errors: unknown[] = [];
  let reads = 0;
  const deps: BuiltinMcpAudit = {
    refusals: {
      async sessionState() {
        reads++;
        if (options.readFails) throw new Error("db down");
        return options.subject === undefined ? subject : options.subject;
      },
      async recordRefusal(record) {
        if (options.writeFails) throw new Error("db down");
        recorded.push(record);
      },
    },
    onReceiptError: (error) => errors.push(error),
  };
  return { deps, recorded, errors, reads: () => reads };
}

function githubEgress(
  state: Partial<GitHubMcpSessionState> | null,
  deps: BuiltinMcpAudit,
) {
  return createBuiltinMcpEgress(
    githubMcpEgress({
      store: {
        sessionState: async () =>
          state === null ? null : { ...githubState, ...state },
      },
      grantKey: KEY,
    }),
    deps,
  );
}

describe("a built-in MCP server's refusal receipt", () => {
  test("werft: a method it does not route is FORBIDDEN as before, with one receipt however often the turn asks", async () => {
    const { deps, recorded } = audit();
    const decide = createBuiltinMcpEgress(
      werftMcpEgress({ grantKey: KEY }),
      deps,
    );
    const ids = new Set<string | undefined>();
    for (let round = 0; round < 3; round++) {
      const decision = await decide(
        fenced,
        rpc("werft", "completion/complete"),
      );
      expect(decision.kind === "refused" && decision).toMatchObject({
        code: "FORBIDDEN",
        message: "JSON-RPC method completion/complete is not routed",
      });
      ids.add(decision.kind === "refused" ? decision.receiptId : "granted");
    }
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBe(recorded[0]?.id);
    expect(recorded[0]).toMatchObject({
      code: "FORBIDDEN",
      ownerId: "owner-a",
      sessionId: "sess-1",
      turnId: "3",
      status: "failed",
      result: {
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "werft",
        reason: "method_not_routed",
      },
    });
  });

  test("werft: a granted exchange reads nothing for a receipt", async () => {
    const { deps, recorded, reads } = audit();
    const decide = createBuiltinMcpEgress(
      werftMcpEgress({ grantKey: KEY }),
      deps,
    );
    expect(
      (await decide(fenced, rpc("werft", "tools/call", "about"))).kind,
    ).toBe("granted");
    expect(reads()).toBe(0);
    expect(recorded).toEqual([]);
  });

  test("github: a session a routine of its agent opened passes initialize, and its tool calls reach the server", async () => {
    const { deps, recorded } = audit();
    const egress = githubEgress(
      {
        actor: {
          principal: { kind: "installation", id: crypto.randomUUID() },
          actor_user_id: null,
          agent_id: "agent-1",
        },
      },
      deps,
    );
    for (const request of [
      rpc("github", "initialize"),
      rpc("github", "tools/call", "list_repositories"),
      // A write reaches the server too, which refuses it with its reason.
      rpc("github", "tools/call", "submit_review"),
    ]) {
      expect((await egress(fenced, request)).kind).toBe("granted");
    }
    expect(recorded).toEqual([]);
  });

  test("github: off, a session neither a person, a key nor a routine started, an unrouted method and an unexposed tool each leave a FORBIDDEN receipt naming the tool, never its arguments", async () => {
    const cases: [
      Partial<GitHubMcpSessionState>,
      ReturnType<typeof rpc>,
      string,
      McpCallRefusalRecord["result"]["reason"],
    ][] = [
      [
        { enabled: false },
        rpc("github", "tools/call", "submit_review"),
        "GitHub is turned off for this agent",
        "server_off",
      ],
      [
        // The store names a routine's session by its installation; null is
        // a session no person, key or routine started.
        { actor: null },
        rpc("github", "initialize"),
        "The session names no one who started it",
        "no_actor",
      ],
      [
        {},
        rpc("github", "resources/read"),
        "JSON-RPC method resources/read is not routed",
        "method_not_routed",
      ],
      [
        {},
        rpc("github", "tools/call", "delete_repository"),
        "The agent's settings do not offer this GitHub tool",
        "tool_not_allowed",
      ],
    ];
    for (const [state, request, message, reason] of cases) {
      const { deps, recorded } = audit();
      const decision = await githubEgress(state, deps)(fenced, request);
      expect(decision.kind === "refused" && decision).toMatchObject({
        code: "FORBIDDEN",
        message,
        receiptId: recorded[0]?.id,
      });
      expect(recorded[0]?.result).toEqual({
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "github",
        reason,
        ...(request.rpc.tool === null ? {} : { tool: request.rpc.tool }),
      });
    }
  });

  test("github: a session with no settings to read is refused with no receipt and no read for one", async () => {
    const { deps, recorded, reads } = audit();
    for (const state of [null, { github: null }]) {
      const decision = await githubEgress(state, deps)(
        fenced,
        rpc("github", "tools/call", "submit_review"),
      );
      expect(decision.kind === "refused" && decision).toEqual({
        kind: "refused",
        status: 403,
        code: "FORBIDDEN",
        message: "This session has no GitHub settings",
        agent: agentError("GITHUB_DISABLED"),
      });
    }
    expect(reads()).toBe(0);
    expect(recorded).toEqual([]);
  });

  test("a session pinning no release, or a receipt that cannot be read for or written, still refuses as before", async () => {
    for (const options of [
      { subject: null },
      { readFails: true },
      { writeFails: true },
    ]) {
      const { deps, recorded, errors } = audit(options);
      const decision = await githubEgress({ enabled: false }, deps)(
        fenced,
        rpc("github", "tools/call", "submit_review"),
      );
      expect(decision).toEqual({
        kind: "refused",
        status: 403,
        code: "FORBIDDEN",
        message: "GitHub is turned off for this agent",
        agent: agentError("GITHUB_DISABLED"),
      });
      expect(recorded).toEqual([]);
      expect(errors.length).toBe(options.subject === null ? 0 : 1);
    }
  });
});
