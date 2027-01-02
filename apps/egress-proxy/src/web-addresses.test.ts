import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { approvalInputHash } from "@werft-ai/system/approval-input-hash";
import { startLocalSite } from "@werft-ai/testkit/fakes/local-site";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import { mayComeOf } from "./web-addresses.ts";

const bearer = randomBytes(32).toString("base64url");
const attempt = randomBytes(32).toString("base64url");
const PAGE = "https://page.example/a?id=1";
const NOTE = "https://note.example/b";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

type Told = { met: string[]; ask: string[] };

/**
 * The proxy before `answer`, with an authorizer that knows an assistant's
 * session, whose answers it marks, or any other agent's.
 */
function before(
  answer: () => Response,
  options: {
    assistant?: boolean;
    report?: () => Response | Promise<Response>;
  } = {},
) {
  const { assistant = true, report } = options;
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
      folder: request.headers.get("x-werft-tool-folder"),
      exchange: request.headers.get("x-werft-exchange-id"),
    });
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

const result = (text: string, more = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  result: { content: [{ type: "text", text }], ...more },
});
const told = (noted: Partial<Told>) =>
  ({ session_id: "s", attempt_id: "a", met: [], ask: [], ...noted }) as Told;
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

describe("a call of a tool", () => {
  test("is asked for with the digest an allow of it is kept under, and nothing it holds", async () => {
    const proxy = before(() => Response.json(result("ok")));
    const digestOf = async (args: unknown) => {
      expect((await proxy.call(args)).status).toBe(200);
      return proxy.asked.at(-1)?.digest;
    };
    const args = { text: "one", to: "team" };
    const allowed = approvalInputHash("mcp__notes__look", args);
    expect(await digestOf(args)).toBe(allowed);
    expect(await digestOf({ to: "team", text: "one" })).toBe(allowed);
    expect(await digestOf({ to: "team", text: "onE" })).not.toBe(allowed);
    expect(await digestOf(undefined)).toBe(
      approvalInputHash("mcp__notes__look", {}),
    );
    expect(proxy.asked).toHaveLength(4);
    expect(proxy.sent()).toBe(4);
    for (const { exchange } of proxy.asked) {
      expect(exchange).toMatch(/^[0-9a-f-]{36}$/);
    }
    const said = JSON.stringify(proxy.asked);
    expect(said).not.toContain("inputHash");
    expect(said).not.toContain("team");
  });

  test("is asked for with the folder it names, and with `?` for one that cannot be told for sure", async () => {
    const proxy = before(() => Response.json(result("ok")));
    for (const [args, folder] of [
      [{ parentId: "1aB_c-9" }, "1aB_c-9"],
      [{ title: "a" }, null],
      [undefined, null],
      [{ parentId: "a b" }, "?"],
      [{ parentId: "" }, "?"],
      [{ parentId: ["f"] }, "?"],
      [{ parent_id: "f" }, "?"],
      [{ parentId: "f", parent_id: "g" }, "?"],
    ] as const) {
      await proxy.call(args);
      expect([args, proxy.asked.at(-1)?.folder]).toEqual([args, folder]);
    }
    expect(JSON.stringify(proxy.asked)).not.toContain("toolFolder");
  });

  test("goes nowhere when another reader could find other arguments in it", async () => {
    const proxy = before(() => Response.json(result("ok")));
    const more = { Arguments: { text: "two" } };
    expect((await proxy.call({ text: "one" }, more)).ok).toBe(false);
    expect(proxy.asked).toEqual([]);
    expect(proxy.sent()).toBe(0);
  });

  test("and its answer are not looked into in any other agent's session", async () => {
    const proxy = before(() => Response.json(result(PAGE)), {
      assistant: false,
    });
    expect(await (await proxy.call({ text: NOTE })).json()).toEqual(
      result(PAGE),
    );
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
    expect(proxy.told).toEqual([told({ ask: [PAGE] })]);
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
  const found = (content: unknown, call = "srv_1") => ({
    type: "content_block_start",
    index: 1,
    content_block: {
      type: "web_search_tool_result",
      tool_use_id: call,
      content,
    },
  });
  const hit = (url: string, more = {}) => ({
    type: "web_search_result",
    url,
    ...more,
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
      content_block: {
        type: "server_tool_use",
        id: "srv_1",
        name: "web_search",
        input: {},
      },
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

  test("are met, past the meter's own line limit", async () => {
    const hits = [hit(PAGE, { encrypted_content: "e".repeat(400_000) })];
    const proxy = before(() =>
      streamed(events(...searched("weekly notes"), found(hits), ...text(NOTE))),
    );
    const answer = await (await proxy.ask()).text();
    expect(answer.length).toBeGreaterThan(400_000);
    expect(proxy.told).toEqual([told({ met: [PAGE] })]);
  });

  test("[보안] are asked about when the search may have made them, or is not known", async () => {
    const made = "https://made.example/?q=quarterly%20numbers";
    const asks = async (query: string | null, call?: string) => {
      const proxy = before(() =>
        streamed(
          events(
            ...(query === null ? [] : searched(query)),
            found([hit(PAGE), hit(made)], call),
          ),
        ),
      );
      await (await proxy.ask()).text();
      return proxy.told;
    };
    expect(await asks("Quarterly numbers")).toEqual([
      told({ met: [PAGE], ask: [made] }),
    ]);
    const unknown = [told({ ask: [PAGE, made] })];
    expect(await asks(null)).toEqual(unknown);
    expect(await asks("")).toEqual(unknown);
    expect(await asks("weekly notes", "srv_2")).toEqual(unknown);
  });

  test("are told of an answer that is one JSON value too", async () => {
    const proxy = before(() =>
      Response.json({
        type: "message",
        content: [
          {
            type: "server_tool_use",
            id: "srv_1",
            name: "web_search",
            input: { query: "weekly notes on note.example" },
          },
          {
            type: "web_search_tool_result",
            tool_use_id: "srv_1",
            content: [hit(PAGE), hit(NOTE)],
          },
        ],
      }),
    );
    await (await proxy.ask()).text();
    expect(proxy.told).toEqual([told({ met: [PAGE], ask: [NOTE] })]);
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
      () => streamed(events(...searched("weekly notes"), found([hit(PAGE)]))),
      { assistant: false },
    );
    expect(await (await proxy.ask()).text()).toContain(PAGE);
    expect(proxy.told).toEqual([]);
  });
});

const TWICE = encodeURIComponent(encodeURIComponent("분기 매출"));

test.each([
  ["how to read a page", PAGE, false],
  ["docs", "https://docs.example/docs/pay", true],
  ["what is example of", "https://a.other.org/example?of=1", false],
  ["quarterly numbers", "https://a.example/?q=quarterly+numbers", true],
  ["Quarterly, NUMBERS", "https://a.example/?q=quarterlynumbers&p=2", true],
  ["quarterly", "https://a.example/quarterly", true],
  ["quarterly numbers", "https://a.example/quarterly", false],
  ["quarterly numbers", "https://a.example/Quarterly_Numbers.html", true],
  [
    "quarterly numbers march",
    "https://a.example/march/numbers#quarterly",
    true,
  ],
  [
    "quarterly numbers march",
    "https://quarterly-numbers-march.a.example/",
    true,
  ],
  [
    "quarterly numbers march",
    "https://quarterly.a.example/numbers?m=march",
    true,
  ],
  ["quarterly%20numbers", "https://a.example/quarterly%2Dnumbers", true],
  ["분기 매출", "https://a.example/분기-매출", true],
  ["분기 매출", "https://a.example/매출/2026/분기", true],
  ["분기 매출", "https://a.example/?q=분기+매출&x=100%", true],
  ["분기 매출", "https://a.example/?x=%ff분기%2F매출", true],
  ["분기 매출", "https://분기-매출.a.example/", true],
  ["분기 매출", "https://a.example/분기", false],
  ["분기 매출", `https://a.example/${TWICE}`, true],
  ["東京 ランチ", "https://a.example/ﾗﾝﾁ/東京", true],
  ["東京 ランチ", "https://a.example/?q=%&w=東京ランチ", true],
  ["東京 ランチ", "https://a.example/東京", false],
  ["100% date", "https://a.example/100%25date", true],
  ["???", PAGE, true],
  ["site:page.example more", PAGE, true],
  ["about sub.page.example", PAGE, true],
  ["open https://elsewhere.org", PAGE, true],
  ["elsewhere.org/some/page", PAGE, true],
  ["https%3A%2F%2Felsewhere.org", PAGE, true],
  ["한국.example 소식", "https://xn--3e0b707e.example/", true],
])("[보안] whether %p may have made %p: %p", (query, address, own) => {
  expect(mayComeOf(query, new URL(address).href)).toBe(own);
});
