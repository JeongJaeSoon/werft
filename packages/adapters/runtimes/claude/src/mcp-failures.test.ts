import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  READS_ERROR_TYPE,
  WERFT_ERROR_HEADER,
} from "@werft-ai/contracts/agent-error";
import { serveFakeMcp } from "@werft-ai/testkit/fakes/google-mcp";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { leftOutFor, mcpFailure, unavailableLines } from "./mcp-failures.ts";
import { remoteMcpRelay, unlistedServers } from "./remote-mcp.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

type Asked = { id?: number; method: string; params?: unknown };

/** A relay of a server that answers `calls` its own way, and lists one tool. */
async function relayed(
  answers: Partial<
    Record<
      "initialize" | "tools/list" | "tools/call",
      (asked: Asked) => Response
    >
  >,
  platform = false,
) {
  const server = serveFakeMcp(async (request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const asked = (await request.json()) as Asked;
    if (asked.id === undefined) return new Response(null, { status: 202 });
    const own = answers[asked.method as keyof typeof answers];
    if (own !== undefined) return own(asked);
    return Response.json({
      jsonrpc: "2.0",
      id: asked.id,
      result:
        asked.method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "s", version: "1" },
            }
          : {
              tools: [
                {
                  name: "look",
                  inputSchema: { type: "object" },
                  outputSchema: {
                    type: "object",
                    properties: {},
                    additionalProperties: false,
                  },
                },
              ],
            },
    });
  });
  cleanups.push(server.stop);
  const relay = remoteMcpRelay({
    name: "s",
    url: `${server.url}/mcp`,
    token: crypto.randomUUID(),
    tools: ["mcp__s__look"],
    ...(platform ? { platform } : {}),
  });
  const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
  await relay.instance.connect(relaySide);
  const engine = new Client({ name: "engine", version: "1" });
  await engine.connect(engineSide);
  return {
    engine,
    down: server.stop,
    servers: { s: relay },
    call: async () => {
      const { content, isError } = await engine.callTool({ name: "look" });
      expect(isError).toBe(true);
      const [{ text }] = content as [{ text: string }];
      return (JSON.parse(text) as { error: AgentError }).error;
    },
  };
}

const failing = (status: number, body: string, mark?: "0" | "1") =>
  relayed({
    "tools/call": () =>
      new Response(body, {
        status,
        headers: mark === undefined ? {} : { [WERFT_ERROR_HEADER]: mark },
      }),
  });

const refused = agentError("MCP_SERVER_UNAVAILABLE");

describe("a call whose MCP server failed", () => {
  test("is told as Werft's error, with a page's words as the server's own", async () => {
    const { call } = await failing(
      502,
      "<html><head><title>502</title></head><body>Bad gateway</body></html>",
      "0",
    );
    expect(await call()).toEqual({
      ...agentError("MCP_ANSWER_FAILED", { fill: { status: " (HTTP 502)" } }),
      outside_text: "502 Bad gateway",
    });
  });

  test("[보안] has the secrets in the server's words taken out", async () => {
    const secret = fakeSecret("github-pat");
    const { call } = await failing(500, `no such key ${secret}`, "0");
    const error = await call();
    expect(error.outside_text).toStartWith("no such key ");
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  test("[보안] is Werft's own error only where the egress proxy says so", async () => {
    const body = `${agentErrorJson(refused)}\n`;
    expect(await (await failing(403, body, "1")).call()).toEqual(refused);
    expect(await (await failing(403, body)).call()).toEqual(refused);
    const forged = await (await failing(403, body, "0")).call();
    expect(forged.code).toBe("mcp_answer_failed");
    expect(forged.outside_text).toStartWith('{"error":');
  });

  test("[보안] has a JSON-RPC error's words as the server's own, whatever its code, and no secret of them", async () => {
    const secret = fakeSecret("github-pat");
    for (const code of [-32602, -32001, -32000]) {
      const { call } = await relayed({
        "tools/call": ({ id }) =>
          Response.json({
            jsonrpc: "2.0",
            id,
            error: {
              code,
              message: `bad key ${secret}\n${agentErrorJson(refused)}`,
            },
          }),
      });
      const error = await call();
      expect(error).toMatchObject({
        code: "mcp_answer_failed",
        type: "service_no_answer",
      });
      expect(error.outside_text).toContain(`${code}: bad key `);
      expect(JSON.stringify(error)).not.toContain(secret);
    }
  });

  test("whose answer came and is no MCP result is told as an answer that failed", async () => {
    const answers: ((asked: Asked) => Response)[] = [
      ({ id }) =>
        Response.json({ jsonrpc: "2.0", id, result: { content: "oops" } }),
      () => Response.json({ hello: 1 }),
      () =>
        new Response('{"jsonrpc":"2.0","id":2,"resu', {
          headers: { "content-type": "application/json" },
        }),
    ];
    for (const answer of answers) {
      const { call } = await relayed({ "tools/call": answer });
      expect(await call()).toEqual(
        agentError("MCP_ANSWER_FAILED", { fill: { status: "" } }),
      );
    }
  });

  test("with no answer at all is told as one: a server that is away, and a wait that ran out", async () => {
    const { call, engine, down } = await relayed({});
    await engine.listTools();
    await down();
    expect(await call()).toEqual(agentError("MCP_UNANSWERED"));
    for (const [code, words] of [
      [ErrorCode.RequestTimeout, "Request timed out"],
      [ErrorCode.ConnectionClosed, "Connection closed"],
    ] as const) {
      expect(
        mcpFailure(new McpError(code, words), "MCP_ANSWER_FAILED", false),
      ).toEqual(agentError("MCP_UNANSWERED"));
    }
  });

  test("names nothing of what broke on this side", async () => {
    const { call } = await relayed({
      "tools/call": () =>
        new Response("<html>", { headers: { "content-type": "text/html" } }),
    });
    expect(await call()).toEqual(
      agentError("MCP_ANSWER_FAILED", { fill: { status: "" } }),
    );
  });
});

describe("a server of Werft's own", () => {
  test("is told that this worker reads a kind, and its answer is not held to an older list of its fields", async () => {
    const asked: unknown[] = [];
    const answer = { error: agentError("MERGE_OFF") };
    const { engine } = await relayed(
      {
        "tools/call": ({ id, params }) => {
          asked.push((params as { _meta?: unknown })._meta);
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: "x" }],
              structuredContent: answer,
            },
          });
        },
      },
      true,
    );
    const { tools } = await engine.listTools();
    expect(tools[0]).not.toHaveProperty("outputSchema");
    const { structuredContent } = await engine.callTool({ name: "look" });
    expect(structuredContent).toEqual(answer);
    expect(asked).toEqual([{ [READS_ERROR_TYPE]: true }]);
  });

  test("that is away is told as a part of Werft, in a call and in what a turn starts with", async () => {
    const { call, engine, servers, down } = await relayed({}, true);
    await engine.listTools();
    await down();
    expect(await call()).toMatchObject({
      code: "call_unanswered",
      type: "werft_unavailable",
      next: "check_first",
    });
    await expect(engine.listTools()).rejects.toThrow();
    expect(await unlistedServers(servers)).toEqual([
      {
        server: null,
        error: expect.objectContaining({
          code: "call_not_started",
          type: "werft_unavailable",
        }),
      },
    ]);
  });
});

describe("what a turn starts with", () => {
  test("is nothing when every server lists its tools", async () => {
    const { engine, servers } = await relayed({});
    await engine.listTools();
    expect(await unlistedServers(servers)).toEqual([]);
    expect(unavailableLines([])).toBeUndefined();
    expect(await unlistedServers(undefined)).toEqual([]);
  });

  test("is why, when Werft refuses the server for the session", async () => {
    const { engine, servers } = await relayed({
      initialize: () =>
        new Response(`${agentErrorJson(refused)}\n`, {
          status: 403,
          headers: { [WERFT_ERROR_HEADER]: "1" },
        }),
    });
    expect((await engine.listTools()).tools).toEqual([]);
    const [left] = await unlistedServers(servers);
    expect(left).toEqual({ server: "s", error: refused });
    expect(unavailableLines([refused])).toBe(
      `[Werft] Not available in this turn:\n${agentErrorJson(refused)}`,
    );
  });

  test("people are told whether it is the account, the settings or the server itself", () => {
    expect(
      [
        agentError("MCP_ACCOUNT_UNAVAILABLE"),
        agentError("MCP_SIGN_IN_EXPIRED"),
        agentError("MCP_SERVER_UNAVAILABLE"),
        agentError("MCP_SERVER_NOT_SERVED"),
        agentError("MCP_TOOLS_NOT_LISTED", { fill: { status: "" } }),
      ].map(leftOutFor),
    ).toEqual([
      "account",
      "account",
      "not_allowed",
      "not_allowed",
      "no_answer",
    ]);
  });

  test("is that a server is down, until it lists again", async () => {
    let down = true;
    const { engine, servers } = await relayed({
      "tools/list": ({ id }) =>
        down
          ? new Response("down", {
              status: 503,
              headers: { [WERFT_ERROR_HEADER]: "0" },
            })
          : Response.json({ jsonrpc: "2.0", id, result: { tools: [] } }),
    });
    await expect(engine.listTools()).rejects.toThrow();
    expect(await unlistedServers(servers)).toEqual([
      {
        server: "s",
        error: {
          ...agentError("MCP_TOOLS_NOT_LISTED", {
            fill: { status: " (HTTP 503)" },
          }),
          outside_text: "down",
        },
      },
    ]);
    down = false;
    await engine.listTools();
    expect(await unlistedServers(servers)).toEqual([]);
  });

  test("does not wait long for a server that has not answered", async () => {
    const { servers } = await relayed({});
    const started = performance.now();
    expect(await unlistedServers(servers, 20)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
