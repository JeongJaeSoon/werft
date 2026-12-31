import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { agentError } from "@werft-ai/contracts/agent-error";
import { mcpConfirmReplyOf, sha256Hex } from "@werft-ai/system/mcp-confirm";
import {
  createFakeGoogleMcp,
  serveFakeMcp,
} from "@werft-ai/testkit/fakes/google-mcp";
import type { McpAsk, McpAskAnswer } from "./mcp-ask.ts";
import { askThrough, remoteMcpRelay } from "./remote-mcp.ts";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

type Sent = { headers: Headers; params: Record<string, unknown> };

/** The relay before a server, and every tool call that reached it. */
async function relayTo(
  handle: (request: Request) => Promise<Response>,
  tools: string[],
  answer?: (ask: McpAsk) => Promise<McpAskAnswer> | McpAskAnswer,
  {
    allowed = [],
    confirms,
    fileInstead = false,
  }: { allowed?: string[]; confirms?: boolean; fileInstead?: boolean } = {},
) {
  const sent: Sent[] = [];
  const server = serveFakeMcp(async (request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const body = await request.text();
    const { method, params } = JSON.parse(body);
    if (method === "tools/call") {
      sent.push({ headers: request.headers, params });
    }
    return handle(new Request(request, { body }));
  });
  stop = server.stop;
  const relay = remoteMcpRelay({
    name: "drive",
    url: `${server.url}/mcp`,
    token: randomUUID(),
    tools: tools.map((tool) => `mcp__drive__${tool}`),
    ...(confirms === undefined ? {} : { confirms }),
    fileInstead,
  });
  const asks: McpAsk[] = [];
  if (answer !== undefined) {
    askThrough(
      { drive: relay },
      {
        language: "ko",
        takeAllowed: (id) => allowed.includes(id),
        ask: async (ask) => {
          asks.push(ask);
          return answer(ask);
        },
      },
    );
  }
  const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
  await relay.instance.connect(relaySide);
  const engine = new Client({ name: "engine", version: "1" });
  await engine.connect(engineSide);
  return {
    asks,
    sent,
    call: (name: string, args: Record<string, unknown> = {}, id = "toolu_1") =>
      engine.callTool({
        name,
        arguments: args,
        ...(id === "" ? {} : { _meta: { "claudecode/toolUseId": id } }),
      }),
  };
}

function google(
  answer?: (ask: McpAsk) => Promise<McpAskAnswer> | McpAskAnswer,
  over?: Parameters<typeof relayTo>[3],
) {
  const fake = createFakeGoogleMcp({ accepts: () => true });
  return relayTo(
    (request) => fake.handle("drive", request),
    ["create_file", "trash_file", "list_recent_files"],
    answer,
    over,
  ).then((relay) => ({ ...relay, fake }));
}

const outcomes = (fake: ReturnType<typeof createFakeGoogleMcp>) =>
  fake.calls().map((call) => call.outcome);

describe("a server that asks before it runs a call", () => {
  test("its question goes to a person as it wrote it, and the same call goes back with their choice", async () => {
    const { asks, call, fake, sent } = await google(() => ({
      choice: "ALLOW_ONCE",
    }));
    const args = { title: "주간 보고.txt" };
    const result = await call("create_file", args);
    expect(result.isError).toBeFalsy();
    expect(outcomes(fake)).toEqual(["refused", "asked", "ran"]);

    const [plain, question, answered] = sent;
    expect(plain?.params._meta).not.toHaveProperty(
      "io.modelcontextprotocol/clientCapabilities",
    );
    expect(question?.headers.get("mcp-name")).toBe("create_file");
    expect(question?.headers.get("accept-language")).toBe("ko");
    expect(answered?.params.arguments).toEqual(args);

    const state = String(answered?.params.requestState);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      toolUseId: "toolu_1",
      tool: "mcp__drive__create_file",
      input: args,
      confirm: {
        server: "drive",
        message: "**Werft** wants to use `create_file`.\n\nAllow this action?",
        options: [
          { value: "ALLOW_ONCE", label: "Allow once" },
          { value: "ALLOW_TOOL_ALWAYS", label: "Always allow this tool" },
          {
            value: "ALLOW_RESOURCE_ALWAYS",
            label: "Always allow for this file",
          },
          { value: "DENY_ONCE", label: "Deny" },
        ],
        key: "approval_choice",
        field: "approval_choice",
        state_sha256: sha256Hex(state),
        contents: [],
      },
    });
    // What the egress proxy reads out of the call is the one choice.
    expect(
      mcpConfirmReplyOf("create_file", answered?.params ?? {}),
    ).toMatchObject({ choice: "ALLOW_ONCE" });
  });

  test("once it has asked, calls go out as from a client that can be asked", async () => {
    const { call, fake } = await google(() => ({ choice: "ALLOW_ONCE" }));
    await call("create_file", { title: "a" });
    await call("trash_file", { fileId: "x" }, "toolu_2");
    expect(outcomes(fake)).toEqual(["refused", "asked", "ran", "asked", "ran"]);
  });

  test("[보안] only a call its person allowed says from the first that they can be asked, and only to a server known to ask", async () => {
    const answer = () => ({ choice: "ALLOW_ONCE" });
    const first = async (over: Parameters<typeof relayTo>[3]) => {
      const { call, fake } = await google(answer, over);
      await call("create_file", { title: "a" });
      const seen = outcomes(fake);
      await stop?.();
      stop = undefined;
      return seen;
    };
    const before: Awaited<ReturnType<typeof first>> = [
      "refused",
      "asked",
      "ran",
    ];
    expect(await first({ confirms: true, allowed: ["toolu_1"] })).toEqual([
      "asked",
      "ran",
    ]);
    expect(await first({ confirms: true, allowed: ["toolu_2"] })).toEqual(
      before,
    );
    expect(await first({ allowed: ["toolu_1"] })).toEqual(before);
  });

  test("a refusal declines, and the model is told whose word it was and to go on without it", async () => {
    const { call, fake } = await google(() => ({
      refused: agentError("REQUEST_DENIED", { fill: { how: "" } }),
    }));
    const result = await call("create_file", { title: "a" });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain("The user denied this request.");
    expect(text).toContain("Do not make this call again");
    expect(text).toContain("Go on with the rest of the task");
    expect(outcomes(fake)).toEqual(["refused", "asked", "declined"]);
    expect(fake.files.size).toBe(0);
  });

  test.each([true, false])(
    "where nobody is there to ask, only a server whose work can be a file (%p) leaves another way open",
    async (fileInstead) => {
      const { call, fake } = await google(
        () => ({
          refused: agentError("ROUTINE_ASKS_NO_ONE", {
            fill: { rule: "Finish the rest." },
          }),
        }),
        { fileInstead },
      );
      const text = JSON.stringify(
        (await call("create_file", { title: "a" })).content,
      );
      expect(text).toContain("No person decided it");
      expect(text.includes("another way")).toBe(!fileInstead);
      expect(fake.files.size).toBe(0);
    },
  );

  test("a person's no stands with a server whose work can be a file", async () => {
    const { call } = await google(
      () => ({ refused: agentError("REQUEST_DENIED", { fill: { how: "" } }) }),
      { fileInstead: true },
    );
    const { content } = await call("create_file", { title: "a" });
    expect(JSON.stringify(content)).toContain("another way");
  });

  test("a call the engine gives no id for is asked of nobody", async () => {
    const { asks, call, fake } = await google(() => ({
      choice: "ALLOW_ONCE",
    }));
    expect((await call("create_file", { title: "a" }, "")).isError).toBe(true);
    expect(asks).toEqual([]);
    expect(outcomes(fake)).toEqual(["refused", "asked", "declined"]);
  });

  test("with nobody to ask through, its refusal is the tool's error and nothing runs", async () => {
    const { call, fake } = await google();
    expect((await call("create_file", { title: "a" })).isError).toBe(true);
    expect(outcomes(fake)).toEqual(["refused"]);
  });
});

describe("what a server may ask", () => {
  const choice = {
    type: "string",
    oneOf: [
      { const: "go", title: "Go on" },
      { const: "stop", title: "Stop" },
    ],
  };
  const form = (properties: Record<string, unknown>, more = {}) => ({
    ok: {
      method: "elicitation/create",
      params: {
        message: "Go on?",
        requestedSchema: { type: "object", properties },
        ...more,
      },
    },
  });

  /** A server that asks the same each time until it is told no. */
  async function asking(
    inputRequests: Record<string, unknown>,
    state?: string,
  ) {
    return relayTo(
      async (request) => {
        const { id, method, params } = await request.json();
        const say = (result: unknown) =>
          Response.json({ jsonrpc: "2.0", id, result });
        if (id === undefined) return new Response(null, { status: 202 });
        if (method === "initialize") {
          return say({
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "s", version: "1" },
          });
        }
        if (request.headers.get("mcp-protocol-version") !== "2026-07-28") {
          return Response.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32021, message: "Ask me" },
          });
        }
        const declined = Object.values(params.inputResponses ?? {}).some(
          (one) => (one as { action: string }).action === "decline",
        );
        return say(
          declined
            ? { resultType: "complete", content: [], isError: true }
            : {
                resultType: "input_required",
                inputRequests,
                ...(state === undefined ? {} : { requestState: state }),
              },
        );
      },
      ["act"],
      () => ({ choice: "go" }),
    );
  }

  test("one choice written as oneOf is asked; without a state, none is sent back", async () => {
    const { asks, call, sent } = await asking(form({ pick: choice }));
    await call("act");
    expect(asks[0]?.confirm).toMatchObject({
      options: [
        { value: "go", label: "Go on" },
        { value: "stop", label: "Stop" },
      ],
      state_sha256: null,
    });
    expect(sent[2]?.params).not.toHaveProperty("requestState");
  });

  test("a call that keeps asking is given up after three answers", async () => {
    const { asks, call, sent } = await asking(form({ pick: choice }), "s");
    expect((await call("act")).isError).toBe(true);
    expect(asks).toHaveLength(3);
    expect(sent.at(-1)?.params.inputResponses).toEqual({
      ok: { action: "decline" },
    });
  });

  for (const [what, requests] of [
    ["free text", form({ pick: { type: "string" } })],
    ["two fields", form({ pick: choice, also: choice })],
    ["a page to open", form({ pick: choice }, { mode: "url" })],
    [
      "two questions",
      { ...form({ pick: choice }), more: form({ pick: choice }).ok },
    ],
    [
      "more options than a card holds",
      form({
        pick: {
          type: "string",
          enum: Array.from({ length: 11 }, (_, index) => `o${index}`),
        },
      }),
    ],
    [
      "a question too long to show whole",
      form({ pick: choice }, { message: "a".repeat(4_001) }),
    ],
    [
      "something else",
      { ok: { method: "sampling/createMessage", params: {} } },
    ],
  ] as const) {
    test(`${what} is declined and nobody is asked`, async () => {
      const { asks, call } = await asking(requests);
      expect((await call("act")).isError).toBe(true);
      expect(asks).toEqual([]);
    });
  }
});
