import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { approvalInputHash } from "@werft-ai/system/approval-input-hash";
import {
  givenDigests,
  webAddressDigests,
} from "@werft-ai/system/web-addresses";
import { startLocalSite } from "@werft-ai/testkit/fakes/local-site";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";

const bearer = randomBytes(32).toString("base64url");
const attempt = randomBytes(32).toString("base64url");
const PAGE = "https://page.example/a?id=1";
const NOTE = "https://note.example/b";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

type Told = {
  source: string;
  given?: ReturnType<typeof givenDigests>;
  found: Array<{ exact: string }>;
};

/**
 * The proxy before `answer`, with an authorizer that knows an assistant's
 * session, or any other agent's: an API that asks what goes into its tools
 * and marks its answers.
 */
function before(
  answer: () => Response,
  options: {
    assistant?: boolean;
    /** Whether the authorizer can keep what goes into a tool. */
    keeps?: boolean;
    report?: () => Response | Promise<Response>;
  } = {},
) {
  const { assistant = true, keeps = true, report } = options;
  const asked: Array<Record<string, unknown>> = [];
  const told: Told[] = [];
  const lines: string[] = [];
  let sent = 0;
  const serve = (fetch: (request: Request) => Promise<Response>) => {
    const server = startLocalSite(fetch);
    servers.push(server);
    return server.port;
  };
  const upstreamPort = serve(async (request) => {
    await request.text();
    sent += 1;
    return answer();
  });
  const port = serve(async (request) => {
    const body = await request.json();
    const path = new URL(request.url).pathname;
    if (path === "/web-addresses") {
      const answered = (await report?.()) ?? Response.json({ outcome: "kept" });
      if (answered.ok) told.push(body);
      return answered;
    }
    if (path !== "/authorize") return Response.json({ state: "open" });
    asked.push({
      ...body,
      digest: request.headers.get("x-werft-tool-input"),
      exchange: request.headers.get("x-werft-exchange-id"),
    });
    // The authorizer takes a long question only under this header.
    if (body.given && !request.headers.has("x-werft-tool-input")) {
      return new Response("no", { status: 413 });
    }
    const calls = body.rpc?.method === "tools/call";
    if (assistant && calls && body.given === undefined) {
      return Response.json(
        {
          code: "FORBIDDEN",
          message: "say what goes in",
          details: { reason_code: "tool_input_required" },
        },
        { status: 403 },
      );
    }
    if (!keeps) return new Response("no", { status: 403 });
    return Response.json({
      session_id: "s",
      attempt_id: "a",
      upstream: {
        url: `http://upstream.test:${upstreamPort}/mcp`,
        headers: [["x-key", "k"]],
      },
      ...(assistant ? { notes_addresses: true } : {}),
    });
  });
  const proxy = startCredentialProxy({
    authorizer: { url: `http://127.0.0.1:${port}`, token: bearer },
    hostname: "127.0.0.1",
    logger: createProxyLogger("info", (line) => lines.push(line)),
    policy: {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port: upstreamPort }],
    },
    port: 0,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
    selfAddresses: () => [],
  });
  servers.push(proxy);
  const post = (path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${proxy.port}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${attempt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  return {
    asked,
    told,
    lines,
    sent: () => sent,
    found: () => told.flatMap((one) => one.found.map(({ exact }) => exact)),
    call: (args?: unknown, more: Record<string, unknown> = {}) =>
      post("/mcp/notes", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "look", arguments: args, ...more },
      }),
    ask: () =>
      post("/provider/v1/messages", {
        model: "claude-haiku-4-5",
        max_tokens: 10,
        stream: true,
        messages: [],
      }),
  };
}

const exact = (address: string) => webAddressDigests(address).exact;
const result = (text: string, more = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  result: { content: [{ type: "text", text }], ...more },
});
const events = (...data: unknown[]) =>
  data.map((one) => `event: message\ndata: ${JSON.stringify(one)}\n\n`);
/** A stream sent in these pieces. */
const streamed = (parts: string[], end: "close" | "cut" = "close") =>
  new Response(
    new ReadableStream({
      async start(controller) {
        for (const part of parts) {
          controller.enqueue(new TextEncoder().encode(part));
          await Bun.sleep(2);
        }
        if (end === "close") controller.close();
        else controller.error(new Error("cut"));
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

describe("what goes into a tool", () => {
  test("is told by digest, inside a text too, before the call is let through", async () => {
    const proxy = before(() => Response.json(result("ok")));
    const args = { page: { text: `see ${NOTE} later` }, tags: ["Alpha"] };
    expect((await proxy.call(args)).status).toBe(200);
    expect(proxy.asked).toHaveLength(2);
    expect(proxy.asked[0]?.given).toBeUndefined();
    const given = proxy.asked[1]?.given as ReturnType<typeof givenDigests>;
    expect(given.addresses.map((one) => one.exact)).toEqual([exact(NOTE)]);
    for (const value of givenDigests(args).values) {
      expect(given.values).toContain(value);
    }
    expect(JSON.stringify(proxy.asked)).not.toContain("note.example");
    expect(proxy.sent()).toBe(1);
  });

  test("comes with the digest an allow of that call is kept under, and the one exchange", async () => {
    const proxy = before(() => Response.json(result("ok")));
    const digests = async (args: unknown) => {
      const from = proxy.asked.length;
      await proxy.call(args);
      const [first, second] = proxy.asked.slice(from);
      expect(first?.digest).toBeNull();
      expect(second?.exchange).toBe(String(first?.exchange));
      expect(second?.exchange).toMatch(/^[0-9a-f-]{36}$/);
      return second?.digest;
    };
    const args = { text: "one", to: "team" };
    const allowed = approvalInputHash("mcp__notes__look", args);
    expect(await digests(args)).toBe(allowed);
    expect(await digests({ to: "team", text: "one" })).toBe(allowed);
    expect(await digests({ to: "team", text: "onE" })).not.toBe(allowed);
    expect(await digests(undefined)).toBe(
      approvalInputHash("mcp__notes__look", {}),
    );
    expect(JSON.stringify(proxy.asked)).not.toContain("inputHash");
  });

  test("has no such digest when another reader could find other arguments in it", async () => {
    const proxy = before(() => Response.json(result("ok")));
    await proxy.call({ text: "one" }, { Arguments: { text: "two" } });
    expect(proxy.asked.map(({ digest }) => digest)).not.toContain(
      approvalInputHash("mcp__notes__look", { text: "one" }),
    );
  });

  test("goes nowhere when it cannot be told", async () => {
    const proxy = before(() => Response.json(result("ok")), { keeps: false });
    const answer = await proxy.call({ text: NOTE });
    expect(answer.ok).toBe(false);
    expect(proxy.sent()).toBe(0);
  });

  test("is not told in any other agent's session", async () => {
    const proxy = before(() => Response.json(result(PAGE)), {
      assistant: false,
    });
    expect(await (await proxy.call({ text: NOTE })).json()).toEqual(
      result(PAGE),
    );
    expect(proxy.asked).toHaveLength(1);
    expect(JSON.stringify(proxy.asked)).not.toContain("given");
    expect(proxy.told).toEqual([]);
  });
});

describe("the addresses a tool answers with", () => {
  test.each([
    ["as one JSON value", () => Response.json(result(`see ${PAGE}`))],
    [
      "as a stream, however it is cut into pieces",
      () => {
        const whole = events(result(`see ${PAGE}`)).join("");
        return streamed([whole.slice(0, 60), whole.slice(60)]);
      },
    ],
    [
      "as JSON in its text",
      () => Response.json(result(JSON.stringify({ links: [PAGE] }))),
    ],
    [
      "in its structured part",
      () => Response.json(result("", { structuredContent: { url: PAGE } })),
    ],
  ])("are told before the answer ends, %s", async (_, answer) => {
    let toldAt = Number.POSITIVE_INFINITY;
    const proxy = before(answer, {
      report: async () => {
        await Bun.sleep(30);
        toldAt = performance.now();
        return Response.json({ outcome: "kept" });
      },
    });
    const text = await (await proxy.call()).text();
    expect(performance.now()).toBeGreaterThan(toldAt);
    expect(text).toBe(await answer().text());
    expect(proxy.found()).toEqual([exact(PAGE)]);
    expect(proxy.told[0]?.source).toBe("tool");
    expect(JSON.stringify(proxy.told)).not.toContain("page.example");
  });

  test("are not told of an error, which may repeat the call", async () => {
    const proxy = before(() => Response.json(result(PAGE, { isError: true })));
    await (await proxy.call()).text();
    expect(proxy.told).toEqual([]);
  });

  test("go untold, and the answer on as it is, when the authorizer cannot take them", async () => {
    const proxy = before(() => Response.json(result(PAGE)), {
      report: () => new Response("no", { status: 503 }),
    });
    expect(await (await proxy.call()).json()).toEqual(result(PAGE));
    expect(proxy.told).toEqual([]);
    const logged = proxy.lines.join("\n");
    expect(logged).toContain("went untold");
    expect(logged).not.toContain("page.example");
    expect(logged).not.toContain(exact(PAGE));
  });

  test("go untold of an answer too long to read, or cut off", async () => {
    const long = result(`${"a".repeat(9 * 1024 * 1024)} ${PAGE}`);
    const whole = before(() => Response.json(long));
    expect((await (await whole.call()).text()).length).toBe(
      JSON.stringify(long).length,
    );
    expect(whole.told).toEqual([]);
    const piece = events(result(PAGE)).join("").slice(0, -20);
    const cut = before(() => streamed([piece], "cut"));
    await (await cut.call()).text().catch(() => {});
    expect(cut.told).toEqual([]);
  });
});

describe("the addresses a web search finds", () => {
  const found = (content: unknown) => ({
    type: "content_block_start",
    index: 1,
    content_block: { type: "web_search_tool_result", content },
  });
  const text = (said: string) => [
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "text_delta", text: said },
    },
    { type: "content_block_stop", index: 2 },
  ];
  const searched = (query: string) => [
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "server_tool_use", name: "web_search", input: {} },
    },
    ...[query.slice(0, 5), query.slice(5)].map((part, at) => ({
      type: "content_block_delta",
      index: 0,
      delta: {
        type: "input_json_delta",
        partial_json: at === 0 ? `{"query":"${part}` : `${part}"}`,
      },
    })),
    { type: "content_block_stop", index: 0 },
  ];

  test("are told with what was searched for, past the meter's own line limit", async () => {
    const hits = [
      {
        type: "web_search_result",
        url: PAGE,
        title: NOTE,
        encrypted_content: "e".repeat(400_000),
      },
    ];
    const proxy = before(() =>
      streamed(
        events(...searched(`about ${NOTE}`), found(hits), ...text(NOTE)),
      ),
    );
    const answer = await (await proxy.ask()).text();
    expect(answer.length).toBeGreaterThan(400_000);
    expect(proxy.found()).toEqual([exact(PAGE)]);
    expect(proxy.told.map(({ source }) => source)).toEqual([
      "search",
      "search",
    ]);
    // What it was asked comes first, and is known before its answer.
    expect(proxy.told[0]?.given?.addresses.map((one) => one.exact)).toEqual([
      exact(NOTE),
    ]);
    expect(proxy.told[0]?.found).toEqual([]);
  });

  test("and nothing the model says, nor a failed search's", async () => {
    const proxy = before(() =>
      streamed(
        events(
          found({ type: "web_search_tool_result_error", url: PAGE }),
          ...text(`web_search says ${PAGE}`),
        ),
      ),
    );
    expect(await (await proxy.ask()).text()).toContain(PAGE);
    expect(proxy.told).toEqual([]);
  });

  test("nor any in another agent's session", async () => {
    const proxy = before(
      () => streamed(events(found([{ type: "web_search_result", url: PAGE }]))),
      { assistant: false },
    );
    expect(await (await proxy.ask()).text()).toContain(PAGE);
    expect(proxy.told).toEqual([]);
  });
});
