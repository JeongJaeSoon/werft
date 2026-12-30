import { afterEach, describe, expect, test } from "bun:test";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import { type FakeMcp, startFakeMcp } from "@werft-ai/testkit/fake-mcp";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import type { PermissionMode } from "./config.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";

const WHOAMI = "mcp__fake__whoami";
/** The server lists it too; the runs below leave it out. */
const LEFT_OUT = "mcp__fake__other";
/** The fake server's description of `whoami`, which only its definition holds. */
const DEFINITION = "Says who the server thinks is calling";
const MODEL = "claude-sonnet-4-5";

let isolated: IsolatedWorkspace | undefined;
let model: FakeAnthropicServer | undefined;
let connected: FakeMcp | undefined;

afterEach(async () => {
  model?.stop();
  await connected?.stop();
  await isolated?.dispose();
  isolated = undefined;
  model = undefined;
  connected = undefined;
});

/** One turn of the pinned engine that searches for `query`, then calls `tool`. */
async function turn(input: {
  permissionMode: PermissionMode;
  query: string;
  tool: string;
  /** The agent's saved tool list. */
  saved?: string[];
  /** What a provider that takes no tool search answers a request that uses it. */
  refusal?: string;
}) {
  isolated = await createIsolatedWorkspace({ prefix: "tool-search-" });
  const { home, workspace } = isolated;
  const bearer = crypto.randomUUID();
  connected = await startFakeMcp({ bearer, marker: "m1" });
  const { refusal } = input;
  let answered = 0;
  model = startFakeAnthropicServer(
    () => {
      const index = answered++;
      if (index === 0) return toolReply("ToolSearch", { query: input.query });
      return index === 1 ? toolReply(input.tool, {}) : textReply("done");
    },
    refusal === undefined
      ? {}
      : {
          failWith: ({ body }) =>
            (refusal.startsWith("messages.")
              ? /"tool_reference"/
              : /"defer_loading"/
            ).test(JSON.stringify(body))
              ? { status: 400, type: "invalid_request_error", message: refusal }
              : undefined,
        },
  );
  const runtime = new ClaudeSdkRuntime({
    endpoints: [model.url],
    models: [MODEL],
  });
  const asked: string[] = [];
  const run = runtime.start(
    {
      claudeConfigDir: home,
      correlationId: "tool-search",
      mode: "new" as const,
      cwd: workspace,
      home,
      maxTurns: 6,
      model: MODEL,
      permissionMode: input.permissionMode,
      profile: {
        kind: "anthropic" as const,
        endpoint: model.url,
        auth: { kind: "api_key" as const, value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      ...(input.saved === undefined
        ? { tools: [], servedTools: [WHOAMI] }
        : { tools: input.saved }),
      identities: { mcpServers: { fake: "binding-1" } },
      mcpServers: {
        fake: remoteMcpRelay({
          name: "fake",
          url: `http://127.0.0.1:${connected.port}/mcp`,
          token: bearer,
          tools: [WHOAMI],
        }),
      },
    },
    {
      onPermission: async ({ tool }) => {
        asked.push(tool);
        return { behavior: "allow" };
      },
    },
  );
  const consume = (async () => {
    for await (const _frame of run) {
      // Drained so the run can end.
    }
  })();
  run.send({ message: "check", uuid: crypto.randomUUID() });
  run.finishInput();
  await Promise.race([
    consume,
    Bun.sleep(60_000).then(() => {
      throw new Error("The turn did not finish");
    }),
  ]);
  return {
    requests: model.requests.map((request) => JSON.stringify(request.body)),
    asked,
    ran: connected.calls().calls,
  };
}

describe("a session's MCP tools behind tool search, against the actual SDK", () => {
  test.each<PermissionMode>([
    "default",
    "acceptEdits",
    "dontAsk",
    "bypassPermissions",
    "auto",
  ])(
    "in %s the first request names a tool without its definition, and the tool runs once found",
    async (permissionMode) => {
      const { requests, asked, ran } = await turn({
        permissionMode,
        query: `select:${WHOAMI}`,
        tool: WHOAMI,
      });
      expect(requests[0]).toContain(WHOAMI);
      expect(requests[0]).not.toContain(DEFINITION);
      expect(requests[1]).toContain("tool_reference");
      expect(requests[1]).toContain(DEFINITION);
      expect(asked).toEqual([]);
      expect(ran).toBe(1);
    },
    90_000,
  );

  test("in plan mode the search is not asked for, and the tool still is", async () => {
    const { requests, asked } = await turn({
      permissionMode: "plan",
      query: `select:${WHOAMI}`,
      tool: WHOAMI,
    });
    expect(requests[1]).toContain(DEFINITION);
    expect(asked).toEqual([WHOAMI]);
  }, 90_000);

  test("an agent whose saved list names no search has it all the same", async () => {
    const { requests, ran } = await turn({
      permissionMode: "bypassPermissions",
      query: `select:${WHOAMI}`,
      tool: WHOAMI,
      saved: ["Read", WHOAMI],
    });
    expect(requests[0]).not.toContain(DEFINITION);
    expect(requests[1]).toContain(DEFINITION);
    expect(ran).toBe(1);
  }, 90_000);

  test.each([
    "tools.1.custom.defer_loading: Extra inputs are not permitted",
    "messages.2.content.0: Input tag 'tool_reference' found using 'type' does not match any of the expected tags",
  ])(
    "a provider that takes no search gets every definition, and the turn goes on: %s",
    async (refusal) => {
      const { requests, ran } = await turn({
        permissionMode: "bypassPermissions",
        query: `select:${WHOAMI}`,
        tool: WHOAMI,
        refusal,
      });
      expect(requests.at(-1)).toContain(DEFINITION);
      expect(ran).toBe(1);
    },
    90_000,
  );

  test("a tool the run leaves out is not found, and a call to it does not leave", async () => {
    const { requests, ran } = await turn({
      permissionMode: "default",
      query: `select:${LEFT_OUT}`,
      tool: LEFT_OUT,
    });
    expect(requests[0]).not.toContain(LEFT_OUT);
    expect(requests[1]).not.toContain("tool_reference");
    expect(ran).toBe(0);
  }, 90_000);
});
