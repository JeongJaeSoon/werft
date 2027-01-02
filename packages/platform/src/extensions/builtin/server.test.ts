import { describe, expect, test } from "bun:test";
import { fakeSecret, whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import { z } from "zod";
import { MASKED } from "../../text-checks.ts";
import { WERFT_MCP_INSTRUCTIONS } from "./instructions.ts";
import { type WerftMcpPart, werftTool } from "./part.ts";
import { docsPart } from "./parts/docs.ts";
import { guidePart } from "./parts/guide.ts";
import { PACKAGES_DOWNLOAD } from "./parts/guide-texts.ts";
import { repositoryCommandsPart } from "./parts/repository-commands.ts";
import {
  createWerftMcpServer,
  USER_INTERACTION_MARK,
  WERFT_MCP_METHODS,
  werftMcpToolNames,
} from "./server.ts";

const GRANT = { sessionId: "session-1", attemptId: "att_1" };
const TOKEN = fakeSecret("github-pat");

test("a delivery exposes one write tool and only fixed outcomes cross its boundary", async () => {
  let delivered = false;
  const recorded: unknown[] = [];
  const call = serverOf([
    repositoryCommandsPart({
      available: async (grant) =>
        delivered && grant.attemptId === GRANT.attemptId,
      async record(grant, input) {
        recorded.push({ grant, input });
        return input.outcome;
      },
    }),
  ]);
  const name = "report_repository_commands";
  const send = (args: unknown) => call("tools/call", { name, arguments: args });
  const args = { repository: "web", outcome: "failed" };
  expect((await call("tools/list")).result?.tools).toEqual([]);
  expect((await send(args)).error?.message).toBe("Unknown tool");
  delivered = true;
  expect((await call("tools/list")).result?.tools).toMatchObject([
    {
      name,
      annotations: { readOnlyHint: false },
      inputSchema: { additionalProperties: false },
    },
  ]);
  for (const extra of [
    { output: TOKEN },
    { [TOKEN]: TOKEN },
    { outcome: "no_result" },
    { sessionId: TOKEN },
  ]) {
    const invalid = await send({ ...args, ...extra });
    expect(invalid.result?.isError).toBe(true);
    expect(JSON.stringify(invalid).includes(TOKEN)).toBe(false);
  }
  expect(recorded).toEqual([]);
  for (const outcome of ["succeeded", "failed", "refused"]) {
    const input = { ...args, outcome };
    expect((await send(input)).result?.structuredContent).toEqual({ outcome });
    expect(recorded.at(-1)).toEqual({
      grant: { ...GRANT, requestId: "req-1" },
      input,
    });
  }
});

type Answer = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

function serverOf(
  parts: readonly WerftMcpPart[],
  onInternalError?: Parameters<
    typeof createWerftMcpServer
  >[0]["onInternalError"],
) {
  const handle = createWerftMcpServer({
    parts,
    version: "v9.9.9",
    ...(onInternalError === undefined ? {} : { onInternalError }),
  });
  return async (method: string, params?: unknown): Promise<Answer> => {
    const answer = await handle(
      GRANT,
      {
        jsonrpc: "2.0",
        id: 1,
        method,
        ...(params === undefined ? {} : { params }),
      },
      "req-1",
    );
    // Here for every test, before one compares, and so prints, the answer.
    expect(JSON.stringify(answer).includes(TOKEN)).toBe(false);
    return answer as Answer;
  };
}

// One part of each kind an area can add.
const seen: unknown[] = [];
const tools: WerftMcpPart = {
  tools: [
    werftTool({
      name: "find",
      description: "Finds a page",
      input: z.object({ query: z.string().min(1) }).strict(),
      call: async (args, call) => {
        seen.push({ args, call });
        return {
          content: [{ type: "text", text: `found ${args.query}` }],
          structuredContent: { query: args.query, leaked: TOKEN },
        };
      },
    }),
    {
      name: "broken",
      description: "Throws",
      inputSchema: { type: "object" },
      call: async () => {
        throw new Error(`boom ${TOKEN}`);
      },
    },
  ],
};
const resources: WerftMcpPart = {
  resources: {
    list: async () => [{ uri: "werft://docs/a", name: "a" }],
    templates: [{ uriTemplate: "werft://docs/{page}", name: "page" }],
    read: async (uri) =>
      uri === "werft://docs/a"
        ? [{ uri, mimeType: "text/markdown", text: `page a ${TOKEN}` }]
        : null,
  },
};
const prompts: WerftMcpPart = {
  prompts: [
    {
      name: "check",
      description: "A check",
      arguments: [{ name: "what", required: true }],
      get: async (args) => ({
        messages: [
          {
            role: "user",
            content: { type: "text", text: `check ${args.what} ${TOKEN}` },
          },
        ],
      }),
    },
  ],
};

describe("the built-in werft MCP server's handshake", () => {
  test("says what it is, as the version it was built as, with its instructions", async () => {
    const ask = serverOf([]);
    const { result } = await ask("initialize", {
      protocolVersion: "2025-06-18",
    });
    expect(result).toEqual({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "werft", title: "Werft", version: "v9.9.9" },
      instructions: WERFT_MCP_INSTRUCTIONS,
    });
    // A revision it does not know gets its newest.
    expect(
      (await ask("initialize", { protocolVersion: "2099-01-01" })).result
        ?.protocolVersion,
    ).toBe("2025-06-18");
    expect((await ask("ping")).result).toEqual({});
  });

  test("the instructions say when to use it first and to check status when unsure, and name no tool but the one that reads the guides", () => {
    // The criteria the owner approved, in the instructions' own words.
    for (const said of [
      "what this agent is connected to in Werft",
      "what it may or may not do here",
      "how to set something up or change a setting in Werft",
      "Use it first, before general knowledge",
      "When it is unclear whether a question is about Werft, check the status first",
      "translate none yourself",
      "never returns a secret value",
      "The first line alone says whom you ask",
      "ask the same question again in the same words",
      "how it is undone",
    ]) {
      expect(WERFT_MCP_INSTRUCTIONS).toContain(said);
    }
    // No other `snake_case` or `mcp__` name: a tool is found by its description.
    expect(WERFT_MCP_INSTRUCTIONS.match(/mcp__|\b[a-z]+_[a-z_]+\b/g)).toEqual([
      "read_skill",
    ]);
  });

  test("its capabilities follow what its parts serve", async () => {
    const capabilitiesOf = async (parts: readonly WerftMcpPart[]) =>
      (await serverOf(parts)("initialize")).result?.capabilities;
    expect(await capabilitiesOf([tools])).toEqual({ tools: {} });
    expect(await capabilitiesOf([resources])).toEqual({
      tools: {},
      resources: {},
    });
    expect(await capabilitiesOf([tools, resources, prompts])).toEqual({
      tools: {},
      resources: {},
      prompts: {},
    });
  });
});

describe("what the parts add", () => {
  const ask = serverOf([tools, resources, prompts]);

  test("tools are listed read-only, in part order, and called with parsed arguments and the grant's session", async () => {
    expect((await ask("tools/list")).result).toEqual({
      tools: [
        {
          name: "find",
          description: "Finds a page",
          inputSchema: expect.objectContaining({
            type: "object",
            required: ["query"],
          }),
          annotations: { readOnlyHint: true },
        },
        {
          name: "broken",
          description: "Throws",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      ],
    });
    expect(werftMcpToolNames([tools, resources, prompts])).toEqual([
      "find",
      "broken",
    ]);
    seen.length = 0;
    const called = await ask("tools/call", {
      name: "find",
      arguments: { query: "github" },
    });
    expect(called.result?.content).toEqual([
      { type: "text", text: "found github" },
    ]);
    expect(seen).toEqual([
      {
        args: { query: "github" },
        call: { ...GRANT, requestId: "req-1" },
      },
    ]);
  });

  test("arguments the tool's schema refuses are a tool error, and the tool is not run", async () => {
    seen.length = 0;
    const called = await ask("tools/call", { name: "find", arguments: {} });
    expect(called.result?.isError).toBe(true);
    expect(called.result?.content).toEqual([
      { type: "text", text: expect.stringContaining("`query`: ") },
    ]);
    expect(seen).toEqual([]);
    expect((await ask("tools/call", { name: "nope" })).error).toEqual({
      code: -32602,
      message: "Unknown tool",
    });
  });

  test("resources are listed, templated and read by the part that owns the URI", async () => {
    expect((await ask("resources/list")).result).toEqual({
      resources: [{ uri: "werft://docs/a", name: "a" }],
    });
    expect((await ask("resources/templates/list")).result).toEqual({
      resourceTemplates: [{ uriTemplate: "werft://docs/{page}", name: "page" }],
    });
    expect(
      (await ask("resources/read", { uri: "werft://docs/a" })).result,
    ).toEqual({
      contents: [
        {
          uri: "werft://docs/a",
          mimeType: "text/markdown",
          text: `page a ${MASKED}`,
        },
      ],
    });
    expect(
      (await ask("resources/read", { uri: "werft://docs/b" })).error,
    ).toEqual({ code: -32002, message: "Resource not found" });
  });

  test("prompts are listed and filled, and a missing required argument is refused", async () => {
    expect((await ask("prompts/list")).result).toEqual({
      prompts: [
        {
          name: "check",
          description: "A check",
          arguments: [{ name: "what", required: true }],
        },
      ],
    });
    expect(
      (
        await ask("prompts/get", {
          name: "check",
          arguments: { what: "slack" },
        })
      ).result,
    ).toEqual({
      messages: [
        {
          role: "user",
          content: { type: "text", text: `check slack ${MASKED}` },
        },
      ],
    });
    expect((await ask("prompts/get", { name: "check" })).error).toEqual({
      code: -32602,
      message: "Missing argument what",
    });
    expect((await ask("prompts/get", { name: "nope" })).error?.code).toBe(
      -32602,
    );
  });
});

describe("a tool only some sessions see", () => {
  const ran: string[] = [];
  let shown = false;
  const ask = serverOf([
    tools,
    {
      tools: [
        {
          name: "record",
          description: "Writes",
          inputSchema: { type: "object" },
          writes: true,
          availableTo: async (call) => shown && call.sessionId === "session-1",
          call: async (_args, call) => {
            ran.push(call.sessionId);
            return { content: [{ type: "text", text: "recorded" }] };
          },
        },
      ],
    },
  ]);
  const names = async () =>
    ((await ask("tools/list")).result?.tools as { name: string }[]).map(
      (tool) => tool.name,
    );

  test("a session it is not available to does not see it, and calling it by name finds no tool and runs nothing", async () => {
    shown = false;
    ran.length = 0;
    expect(await names()).toEqual(["find", "broken"]);
    expect((await ask("tools/call", { name: "record" })).error).toEqual({
      code: -32602,
      message: "Unknown tool",
    });
    expect(ran).toEqual([]);
  });

  test("a session it is available to sees it without the read-only hint, beside the others that keep it, and calls it", async () => {
    shown = true;
    ran.length = 0;
    const listed = (await ask("tools/list")).result?.tools as {
      name: string;
      annotations: { readOnlyHint: boolean };
    }[];
    expect(
      listed.map((tool) => [tool.name, tool.annotations.readOnlyHint]),
    ).toEqual([
      ["find", true],
      ["broken", true],
      ["record", false],
    ]);
    expect(
      (await ask("tools/call", { name: "record" })).result?.content,
    ).toEqual([{ type: "text", text: "recorded" }]);
    expect(ran).toEqual(["session-1"]);
  });

  test("a check that throws lists nothing and calls nothing, with a fixed sentence", async () => {
    // The tool itself would answer: only the check stands between.
    const called: string[] = [];
    const failing = serverOf([
      {
        tools: [
          {
            name: "record",
            description: "Writes",
            inputSchema: { type: "object" },
            availableTo: async () => {
              throw new Error("down");
            },
            call: async (_args, call) => {
              called.push(call.sessionId);
              return { content: [{ type: "text", text: "recorded" }] };
            },
          },
        ],
      },
    ]);
    expect((await failing("tools/list")).error?.code).toBe(-32603);
    expect(
      (await failing("tools/call", { name: "record" })).result?.isError,
    ).toBe(true);
    expect(called).toEqual([]);
  });
});

test("a tool whose calls a person approves is marked for the engine, one that cannot say whether is too, and no other is", async () => {
  const errors: string[] = [];
  const asking = (name: string, asksPerson?: () => Promise<boolean>) => ({
    name,
    description: name,
    inputSchema: { type: "object" as const },
    call: async () => ({ content: [] }),
    ...(asksPerson === undefined ? {} : { asksPerson }),
  });
  const call = serverOf(
    [
      {
        tools: [
          asking("asks", async () => true),
          asking("unsure", async () => {
            throw new Error("no answer");
          }),
          asking("not-here", async () => false),
          asking("never"),
        ],
      },
    ],
    (error) => errors.push(String(error)),
  );
  const listed = (await call("tools/list")).result?.tools as {
    name: string;
    _meta?: Record<string, unknown>;
  }[];
  expect(listed.map(({ name, _meta }) => [name, _meta])).toEqual([
    ["asks", { [USER_INTERACTION_MARK]: true }],
    ["unsure", { [USER_INTERACTION_MARK]: true }],
    ["not-here", undefined],
    ["never", undefined],
  ]);
  expect(errors).toHaveLength(1);
});

describe("no secret value leaves the server", () => {
  test("a value a part returned that is shaped like a credential is masked, in text and in structured content", async () => {
    const ask = serverOf([tools]);
    const called = await ask("tools/call", {
      name: "find",
      arguments: { query: TOKEN },
    });
    expect(called.result).toEqual({
      content: [{ type: "text", text: `found ${MASKED}` }],
      structuredContent: { query: MASKED, leaked: MASKED },
    });
  });

  test("an answer this thread has no time to check still arrives, masked", async () => {
    const ask = serverOf([
      tools,
      {
        resources: {
          list: async () => [],
          read: async (uri) => [
            { uri, mimeType: "text/plain", text: `page ${TOKEN}` },
          ],
        },
      },
    ]);
    const [called, read] = await whileChecksFail(async () => [
      await ask("tools/call", { name: "find", arguments: { query: TOKEN } }),
      await ask("resources/read", { uri: "werft://page" }),
    ]);
    expect(called?.result).toEqual({
      content: [{ type: "text", text: `found ${MASKED}` }],
      structuredContent: { query: MASKED, leaked: MASKED },
    });
    expect(read?.result).toEqual({
      contents: [
        { uri: "werft://page", mimeType: "text/plain", text: `page ${MASKED}` },
      ],
    });
  });

  test("a part that throws answers that the cause is not known, and its exception goes to the log only", async () => {
    const logged: unknown[] = [];
    const ask = serverOf([tools], (error, context) => {
      logged.push([(error as Error).message, context]);
    });
    const called = await ask("tools/call", { name: "broken" });
    const { isError, content } = called.result as {
      isError: boolean;
      content: { text: string }[];
    };
    expect(isError).toBe(true);
    expect(JSON.parse(content[0]?.text ?? "").error).toMatchObject({
      code: "internal_error",
      next: "retry_later",
      reason: "unknown",
    });
    expect(JSON.stringify(called)).not.toContain("boom");
    expect(logged).toEqual([
      [
        `boom ${TOKEN}`,
        {
          method: "tools/call",
          name: "broken",
          call: { ...GRANT, requestId: "req-1" },
        },
      ],
    ]);
    // What a writing tool was asked for may be done already.
    const writing = serverOf([
      {
        tools: (tools.tools ?? []).map((tool) => ({ ...tool, writes: true })),
      },
    ]);
    const wrote = await writing("tools/call", { name: "broken" });
    expect(JSON.stringify(wrote.result)).toContain("check_first");
    // A logger that throws does not take the answer with it.
    const quiet = serverOf([tools], () => {
      throw new Error("logger down");
    });
    expect(
      (await quiet("tools/call", { name: "broken" })).result?.isError,
    ).toBe(true);
  });
});

describe("what the server does not serve", () => {
  test("a method outside its list, and resources or prompts no part has, are not served", async () => {
    const ask = serverOf([tools]);
    for (const method of [
      "completion/complete",
      "resources/list",
      "resources/read",
      "prompts/list",
      "prompts/get",
    ]) {
      expect([method, (await ask(method)).error?.code]).toEqual([
        method,
        -32601,
      ]);
    }
    expect(WERFT_MCP_METHODS).toContain("resources/read");
  });

  test("a notification gets no answer, and a malformed message a JSON-RPC error", async () => {
    const handle = createWerftMcpServer({ parts: [], version: "v1" });
    expect(
      await handle(
        GRANT,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        "r",
      ),
    ).toBeNull();
    expect(
      await handle(GRANT, { jsonrpc: "2.0", id: 1, result: {} }, "r"),
    ).toBe(null);
    expect(await handle(GRANT, "nope", "r")).toMatchObject({
      error: { code: -32600 },
    });
    expect(
      await handle(GRANT, { jsonrpc: "2.0", id: {}, method: "ping" }, "r"),
    ).toMatchObject({ error: { code: -32600 } });
  });

  test("two parts naming the same tool or prompt stop the server from being made", () => {
    expect(() =>
      createWerftMcpServer({ parts: [tools, tools], version: "v1" }),
    ).toThrow("name the tool find");
    expect(() =>
      createWerftMcpServer({ parts: [prompts, prompts], version: "v1" }),
    ).toThrow("name the prompt check");
  });
});

describe("the parts as shipped", () => {
  test("each area has its own part, and together they make a server", async () => {
    const context = { version: "v9.9.9" };
    const parts = [
      docsPart(context, []),
      guidePart(context, async () => false),
    ];
    const ask = serverOf(parts);
    const { result } = await ask("initialize");
    expect(result?.instructions).toBe(
      `${WERFT_MCP_INSTRUCTIONS}\n\n${PACKAGES_DOWNLOAD}`,
    );
    const listed = (await ask("tools/list")).result?.tools as {
      name: string;
    }[];
    expect(listed.map((tool) => tool.name)).toEqual(werftMcpToolNames(parts));
  });
});
