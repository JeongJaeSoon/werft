import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createWaitRoom } from "./admission.ts";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import type { EgressPolicy } from "./policy.ts";
import { startEgressProxy } from "./proxy.ts";

// A credential exchange past the proxy's slots: it waits its turn in the
// line (exchange-line.ts) rather than being refused, a model call as long as
// it is held. The line's own order and times are in exchange-line.test.ts.

const AUTHORIZER_TOKEN = randomBytes(24).toString("hex");
const tokenOf = () => `wst_${randomBytes(18).toString("hex")}`;
const silent = createProxyLogger("error", () => {});
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const answered = () =>
  Response.json({
    id: "msg_1",
    model: "m-call",
    usage: { input_tokens: 9, output_tokens: 3 },
  });

/**
 * The provider. While `hold()` is on, a call's answer waits for `letGo()`,
 * which answers the oldest waiting; `answers` are given in turn before that.
 */
function provider(answers: Array<() => Response | Promise<Response>> = []) {
  const bodies: string[] = [];
  const waiting: Array<() => void> = [];
  let holding = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push(await request.text());
      const next = answers.shift();
      if (next !== undefined) return next();
      if (holding) await new Promise<void>((go) => waiting.push(go));
      return answered();
    },
  });
  servers.push(server);
  return {
    port: server.port ?? 0,
    bodies,
    hold: () => {
      holding = true;
    },
    letGo: () => waiting.shift()?.(),
    letAllGo: () => {
      holding = false;
      for (const go of waiting.splice(0)) go();
    },
  };
}

type Report = { path: string; headers: Record<string, string>; body: string };

/** The authorizer: `answer` for each grant question, by its token and purpose. */
function authorizer(
  answer: (asked: {
    token: string;
    purpose: string;
  }) => Response | Promise<Response>,
) {
  const asked: Array<{ token: string; purpose: string }> = [];
  const reports: Report[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = await request.text();
      if (path === "/usage" || path === "/exchanges") {
        reports.push({
          path,
          headers: Object.fromEntries(request.headers),
          body,
        });
        return path === "/usage"
          ? Response.json({})
          : Response.json({ state: "open" }, { status: 201 });
      }
      const question = JSON.parse(body) as { token: string; purpose: string };
      asked.push(question);
      return answer(question);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, asked, reports };
}

const upstreamOf = (port: number) => ({
  url: `http://upstream.test:${port}/base`,
  headers: [["x-api-key", "provider-key"]],
});
const sessionGrant = (port: number, grade?: "first" | "second") =>
  Response.json({
    session_id: "sess-1",
    attempt_id: "att-1",
    upstream: upstreamOf(port),
    ...(grade === undefined ? {} : { provider_line: grade }),
  });
const callGrant = (port: number, grade: "first" | "second") =>
  Response.json({
    conversation_call_id: crypto.randomUUID(),
    upstream: upstreamOf(port),
    request_limits: {
      path: "/v1/messages",
      model: "m-call",
      max_tokens: 64,
      max_request_bytes: 100_000,
    },
    provider_line: grade,
  });
const waitInLine = (grade: "first" | "second") =>
  Response.json(
    {
      code: "BACKEND_UNAVAILABLE",
      message: "the call waits its turn",
      retryable: true,
      details: { reason_code: `provider_line_${grade}` },
    },
    { status: 503, headers: { "x-werft-ask-again-ms": "20" } },
  );

function proxy(
  authorizerUrl: string,
  upstreamPort: number,
  options: Partial<Parameters<typeof startCredentialProxy>[0]> = {},
) {
  const policy: EgressPolicy = {
    allow: [],
    allowPrivate: [{ host: "upstream.test", port: upstreamPort }],
  };
  const server = startCredentialProxy({
    authorizer: { url: authorizerUrl, token: AUTHORIZER_TOKEN },
    hostname: "127.0.0.1",
    logger: silent,
    policy,
    port: 0,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
    ...options,
  });
  servers.push(server);
  return server;
}

const BODY = '{"model":"m-call","max_tokens":64,"messages":[]}';
const messages = (
  port: number,
  token: string,
  body = BODY,
  host = "127.0.0.1",
) =>
  fetch(`http://${host}:${port}/provider/v1/messages`, {
    method: "POST",
    headers: { "x-api-key": token },
    body,
  });

async function until(done: () => boolean, ms = 5_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

/** Whether `answer` has settled, without waiting for it. */
async function settled(answer: Promise<unknown>): Promise<boolean> {
  return Promise.race([
    answer.then(() => true),
    Bun.sleep(0).then(() => false),
  ]);
}

/** At `want` and before `next`: a loaded runner's timers are late, never early. */
const between = (ms: number, want: number, next: number) => {
  expect(ms).toBeGreaterThanOrEqual(want - 30);
  expect(ms).toBeLessThan(next - 30);
};

describe("a model call past the proxy's slots", () => {
  test("a call past every slot is not answered 503: it waits its turn, asking and sending nothing, and goes when a slot frees", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port, { maxExchanges: 4 });
    const token = tokenOf();
    up.hold();
    const held = Array.from({ length: 4 }, () => messages(server.port, token));
    await until(() => up.bodies.length === 4);

    const next = messages(server.port, token);
    await Bun.sleep(300);

    expect(await settled(next)).toBe(false);
    expect(auth.asked).toHaveLength(4);
    expect(up.bodies).toHaveLength(4);
    up.letGo();
    await until(() => up.bodies.length === 5);
    up.letAllGo();
    expect((await next).status).toBe(200);
    for (const answer of held) expect((await answer).status).toBe(200);
  });

  test("another client that waited first in the same grade goes first", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port, {
      hostname: "::",
      maxExchanges: 1,
    });
    up.hold();
    const held = messages(server.port, tokenOf(), '{"model":"held"}');
    await until(() => up.bodies.length === 1);
    const theirs = messages(
      server.port,
      tokenOf(),
      '{"model":"theirs"}',
      "[::1]",
    );
    await Bun.sleep(50);
    const mine = messages(server.port, tokenOf(), '{"model":"mine"}');
    await Bun.sleep(50);

    up.letGo();
    await until(() => up.bodies.length === 2);
    up.letGo();
    await until(() => up.bodies.length === 3);
    up.letAllGo();

    expect(up.bodies).toEqual([
      '{"model":"held"}',
      '{"model":"theirs"}',
      '{"model":"mine"}',
    ]);
    for (const answer of [held, theirs, mine]) {
      expect((await answer).status).toBe(200);
    }
  });

  test("a token the authorizer named second grade stands behind a call that came after it", async () => {
    const up = provider();
    const second = tokenOf();
    const auth = authorizer(({ token }) =>
      sessionGrant(up.port, token === second ? "second" : undefined),
    );
    const server = proxy(auth.url, up.port, { maxExchanges: 1 });
    // The authorizer says the token's grade on its first grant.
    expect((await messages(server.port, second)).status).toBe(200);
    up.hold();
    const held = messages(server.port, tokenOf(), '{"model":"held"}');
    await until(() => up.bodies.length === 2);
    const behind = messages(server.port, second, '{"model":"second"}');
    await Bun.sleep(50);
    const ahead = messages(server.port, tokenOf(), '{"model":"later"}');
    await Bun.sleep(50);

    up.letGo();
    await until(() => up.bodies.length === 3);
    up.letGo();
    await until(() => up.bodies.length === 4);
    up.letAllGo();

    expect(up.bodies.slice(2)).toEqual([
      '{"model":"later"}',
      '{"model":"second"}',
    ]);
    for (const answer of [held, behind, ahead]) {
      expect((await answer).status).toBe(200);
    }
  });

  test("a call still waiting when its hold ends is answered 503 with retry-after, each at its own time: a conversation call, the first grade, the second grade", async () => {
    const up = provider();
    const tokens = {
      conversation: tokenOf(),
      first: tokenOf(),
      second: tokenOf(),
    };
    const auth = authorizer(({ token }) =>
      token === tokens.conversation
        ? callGrant(up.port, "first")
        : sessionGrant(
            up.port,
            token === tokens.first
              ? "first"
              : token === tokens.second
                ? "second"
                : undefined,
          ),
    );
    const lineHoldMs = { conversation: 300, first: 1_500, second: 900 };
    const server = proxy(auth.url, up.port, { lineHoldMs, maxExchanges: 1 });
    // What the authorizer says of each token, on a call that goes at once.
    for (const token of Object.values(tokens)) {
      expect((await messages(server.port, token)).status).toBe(200);
    }
    up.hold();
    const held = messages(server.port, tokenOf());
    await until(() => up.bodies.length === 4);
    const asked = auth.asked.length;
    const startedAt = performance.now();
    const ended = async (token: string) => {
      const response = await messages(server.port, token);
      const ms = performance.now() - startedAt;
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(
        "no slot came free while the exchange waited its turn; retry in a few seconds\n",
      );
      return ms;
    };

    const [conversation, first, second] = await Promise.all([
      ended(tokens.conversation),
      ended(tokens.first),
      ended(tokens.second),
    ]);

    between(conversation, lineHoldMs.conversation, lineHoldMs.second);
    between(second, lineHoldMs.second, lineHoldMs.first);
    between(first, lineHoldMs.first, lineHoldMs.first + 2_000);
    // Waiting, none asked the authorizer or reached the provider.
    expect(auth.asked).toHaveLength(asked);
    expect(up.bodies).toHaveLength(4);
    up.letAllGo();
    expect((await held).status).toBe(200);
  });

  test("the wait for a slot and the hold in the provider's line are one span from the call's arrival", async () => {
    const up = provider();
    let waits = false;
    const auth = authorizer(() =>
      waits ? waitInLine("second") : sessionGrant(up.port),
    );
    const lineHoldMs = { first: 1_200, second: 1_200 };
    const server = proxy(auth.url, up.port, { lineHoldMs, maxExchanges: 1 });
    up.hold();
    const held = messages(server.port, tokenOf());
    await until(() => up.bodies.length === 1);
    waits = true;
    const startedAt = performance.now();
    const waiting = messages(server.port, tokenOf());
    // Half its hold goes in the line for a slot.
    const inLineMs = 600;
    await Bun.sleep(inLineMs);
    up.letGo();

    const response = await waiting;

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.text()).toContain("provider_line");
    // Counted apart, the two waits would end at their sum.
    between(
      performance.now() - startedAt,
      lineHoldMs.second,
      inLineMs + lineHoldMs.second,
    );
    expect((await held).status).toBe(200);
  });

  test("a judgment's call past every slot stands in no line: it is answered inside the 25 s its caller waits", async () => {
    const quick: Array<() => Response> = [];
    const up = provider(quick);
    const judgment = `wec_${randomBytes(18).toString("hex")}`;
    const auth = authorizer((asked) =>
      asked.token === judgment
        ? callGrant(up.port, "second")
        : sessionGrant(up.port),
    );
    // Held in the line, it would wait well past its caller's 25 s.
    const lineHoldMs = { conversation: 60_000, first: 60_000, second: 60_000 };
    const server = proxy(auth.url, up.port, { lineHoldMs, maxExchanges: 1 });
    up.hold();
    const held = messages(server.port, tokenOf());
    await until(() => up.bodies.length === 1);
    quick.push(answered);
    const startedAt = performance.now();

    const response = await Promise.race([
      messages(server.port, judgment),
      Bun.sleep(25_000).then(() => null),
    ]);

    expect(response?.status).toBe(200);
    expect(performance.now() - startedAt).toBeLessThan(25_000);
    expect(auth.asked.map((asked) => asked.token === judgment)).toEqual([
      false,
      true,
    ]);
    up.letAllGo();
    expect((await held).status).toBe(200);
  }, 30_000);

  test("a judgment's call and a summary's call past every slot, told to wait with their callers, are each answered 429 inside the 25 s their callers wait", async () => {
    const up = provider();
    const judgment = `wec_${randomBytes(18).toString("hex")}`;
    const summary = `wec_${randomBytes(18).toString("hex")}`;
    const auth = authorizer((asked) =>
      asked.token === judgment || asked.token === summary
        ? Response.json(
            {
              code: "BACKEND_UNAVAILABLE",
              message: "the call waits its turn",
              retryable: true,
              details: { reason_code: "provider_line_second" },
            },
            {
              status: 503,
              headers: {
                "x-werft-ask-again-ms": "2500",
                "x-werft-line-caller-waits": "1",
              },
            },
          )
        : sessionGrant(up.port),
    );
    const lineHoldMs = { conversation: 60_000, first: 60_000, second: 60_000 };
    const server = proxy(auth.url, up.port, { lineHoldMs, maxExchanges: 1 });
    up.hold();
    const held = messages(server.port, tokenOf());
    await until(() => up.bodies.length === 1);
    const startedAt = performance.now();
    const answeredBy25s = (callToken: string) =>
      Promise.race([
        messages(server.port, callToken),
        Bun.sleep(25_000).then(() => null),
      ]);

    const answers = await Promise.all([
      answeredBy25s(judgment),
      answeredBy25s(summary),
    ]);

    expect(performance.now() - startedAt).toBeLessThan(25_000);
    for (const response of answers) {
      expect(response?.status).toBe(429);
      expect(response?.headers.get("x-werft-provider-line")).toBe("second");
      expect(response?.headers.get("retry-after")).toBe("3");
    }
    expect(up.bodies).toHaveLength(1);
    up.letAllGo();
    expect((await held).status).toBe(200);
  }, 30_000);
});

describe("request body bytes in flight", () => {
  const WIDE = `{"model":"${"m".repeat(36)}"}`;
  /** A model call's body of exactly `bytes` bytes. */
  const sized = (bytes: number) => `{"model":"${"m".repeat(bytes - 12)}"}`;

  test("model calls waiting for a slot hold none of the room: past the slots, three calls' bytes over the room all go in turn", async () => {
    expect(WIDE).toHaveLength(48);
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port, {
      bodyRooms: { stored: 100, called: 100 },
      maxExchanges: 1,
    });
    up.hold();
    const held = messages(server.port, tokenOf(), WIDE);
    await until(() => up.bodies.length === 1);
    const waiting = [
      messages(server.port, tokenOf(), WIDE),
      messages(server.port, tokenOf(), WIDE),
    ];
    await Bun.sleep(200);

    for (const one of waiting) expect(await settled(one)).toBe(false);
    up.letAllGo();
    for (const one of [held, ...waiting]) {
      expect((await one).status).toBe(200);
    }
  });

  test("a model call that finds its room full is not answered 503: it waits, asking nothing, and goes once the room frees; one that fits the room exactly goes at once", async () => {
    expect(sized(100)).toHaveLength(100);
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port, {
      bodyRooms: { stored: 100, called: 100 },
    });
    up.hold();
    // Exactly the room: in at once.
    const held = messages(server.port, tokenOf(), sized(100));
    await until(() => up.bodies.length === 1);

    const waiting = messages(server.port, tokenOf(), WIDE);
    await Bun.sleep(300);

    expect(await settled(waiting)).toBe(false);
    expect(auth.asked).toHaveLength(1);
    up.letGo();
    await until(() => up.bodies.length === 2);
    up.letAllGo();
    expect((await waiting).status).toBe(200);
    expect((await held).status).toBe(200);
  });

  test("a call that finds no room within its hold is answered 503 with retry-after and ends its connection, and its bytes are let go", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const lineHoldMs = { conversation: 200, first: 200, second: 200 };
    const server = proxy(auth.url, up.port, {
      bodyRooms: { stored: 100, called: 100 },
      lineHoldMs,
    });
    up.hold();
    const held = messages(server.port, tokenOf(), sized(100));
    await until(() => up.bodies.length === 1);
    const startedAt = performance.now();

    const ended = await messages(server.port, tokenOf(), WIDE);

    expect(ended.status).toBe(503);
    expect(ended.headers.get("retry-after")).toBe("1");
    expect(ended.headers.get("connection")).toBe("close");
    expect(await ended.text()).toBe(
      "no slot came free while the exchange waited its turn; retry in a few seconds\n",
    );
    between(performance.now() - startedAt, lineHoldMs.second, 2_000);
    expect(auth.asked).toHaveLength(1);
    up.letAllGo();
    expect((await held).status).toBe(200);
    // Nothing of the ended call is still held: a call the room's size goes.
    expect((await messages(server.port, tokenOf(), sized(100))).status).toBe(
      200,
    );
  });

  test("bundles going to the object store take none of a model call's room, nor a model call any of theirs", async () => {
    const up = provider();
    let answerUpload: () => void = () => {};
    const uploadAnswered = new Promise<void>((answer) => {
      answerUpload = answer;
    });
    const auth = authorizer(async ({ purpose }) => {
      // The upload's question stays unanswered, its body reserved meanwhile.
      if (purpose === "object_store") await uploadAnswered;
      return purpose === "object_store"
        ? new Response("no", { status: 401 })
        : sessionGrant(up.port);
    });
    const server = proxy(auth.url, up.port, {
      bodyRooms: { stored: 100, called: 100 },
    });
    const signed = `AWS4-HMAC-SHA256 Credential=${tokenOf()}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`;
    const upload = (bytes: number) =>
      fetch(`http://127.0.0.1:${server.port}/object-store/bucket/key`, {
        method: "PUT",
        headers: { authorization: signed },
        body: "b".repeat(bytes),
      });
    // All the object store's room.
    const bundle = upload(100);
    await until(() => auth.asked.length === 1);

    const call = await messages(server.port, tokenOf(), WIDE);
    const second = upload(10);
    await Bun.sleep(200);

    expect(call.status).toBe(200);
    // The next upload waits for the object store's room; it is not refused.
    expect(await settled(second)).toBe(false);
    answerUpload();
    expect((await bundle).status).toBe(401);
    expect((await second).status).toBe(401);
  });

  /** An MCP call; `chunked` sends its body as a stream, with no length. */
  const tool = (port: number, body: string, chunked = false) =>
    fetch(`http://127.0.0.1:${port}/mcp/docs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenOf()}`,
        "content-type": "application/json",
      },
      body: chunked
        ? new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(body));
              controller.close();
            },
          })
        : body,
      duplex: "half",
      // Bun's fetch at times sends the next call down a refused call's
      // connection, read there as a 400; a client that sends its whole body
      // is served on it (the kept connection test below).
      keepalive: false,
    } as RequestInit);
  /** A JSON-RPC call of exactly `bytes` bytes. */
  const rpc = (bytes: number) => {
    const head = '{"jsonrpc":"2.0","id":1,"method":"tools/list","pad":"';
    return `${head}${"p".repeat(bytes - head.length - 2)}"}`;
  };
  /** Holds every MCP question until `answer()`, then refuses it. */
  function heldTools(port: number) {
    let answer: () => void = () => {};
    const answered = new Promise<void>((go) => {
      answer = go;
    });
    const auth = authorizer(async ({ purpose }) => {
      if (purpose !== "mcp") return sessionGrant(port);
      await answered;
      return new Response("no", { status: 401 });
    });
    return { auth, answer };
  }

  test("an MCP call's held body takes none of a model call's room: a model call holding no bytes is not answered for it", async () => {
    const up = provider();
    const { auth, answer } = heldTools(up.port);
    const server = proxy(auth.url, up.port, {
      bodyRooms: { stored: 100, called: 100, other: 100 },
    });
    expect(rpc(100)).toHaveLength(100);
    // All the room of the routes that are no model call.
    const held = tool(server.port, rpc(100));
    await until(() => auth.asked.length === 1);

    const call = await messages(server.port, tokenOf(), WIDE);

    expect(call.status).toBe(200);
    answer();
    expect((await held).status).toBe(401);
  });

  test("an exchange that is no model call waits its grade's hold for a slot too, not twenty seconds, and is then answered 503 with retry-after", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const lineHoldMs = { conversation: 300, first: 300, second: 300 };
    const server = proxy(auth.url, up.port, { lineHoldMs, maxExchanges: 1 });
    up.hold();
    const held = messages(server.port, tokenOf(), WIDE);
    await until(() => up.bodies.length === 1);
    const startedAt = performance.now();

    const ended = await tool(server.port, rpc(80));

    between(performance.now() - startedAt, lineHoldMs.second, 2_000);
    expect(ended.status).toBe(503);
    expect(ended.headers.get("retry-after")).toBe("1");
    expect(await ended.text()).toBe(
      "no slot came free while the exchange waited its turn; retry in a few seconds\n",
    );
    expect(auth.asked).toHaveLength(1);
    up.letAllGo();
    expect((await held).status).toBe(200);
  });

  test("a chunked call that is no model call, waiting for a slot, holds none of a model call's room", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port, {
      // Two model calls' 48 bytes fit; with the route's 32 MiB beside them
      // they would not.
      bodyRooms: {
        stored: 32 * 1024 * 1024 + 60,
        called: 32 * 1024 * 1024 + 60,
      },
      maxExchanges: 1,
    });
    up.hold();
    const held = messages(server.port, tokenOf(), WIDE);
    await until(() => up.bodies.length === 1);
    const chunked = tool(server.port, rpc(80), true);
    await Bun.sleep(100);

    // Room for its 48 bytes beside the held call's: it waits for the slot.
    const waiting = messages(server.port, tokenOf(), WIDE);
    await Bun.sleep(200);

    expect(await settled(waiting)).toBe(false);
    up.letAllGo();
    expect((await held).status).toBe(200);
    expect((await chunked).status).toBe(200);
    expect((await waiting).status).toBe(200);
  });

  test("a body larger than its whole room is answered 503 at once, slot or not: a chunked call takes its route's 32 MiB, over a room set at 100 bytes", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port, {
      maxExchanges: 1,
      bodyRooms: { other: 100 },
    });
    up.hold();
    const held = messages(server.port, tokenOf(), WIDE);
    await until(() => up.bodies.length === 1);
    const startedAt = performance.now();

    const over = await tool(server.port, rpc(80), true);

    expect(over.status).toBe(503);
    expect(over.headers.get("retry-after")).toBe("1");
    expect(over.headers.get("connection")).toBe("close");
    expect(await over.text()).toBe("too many request bytes in flight\n");
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(auth.asked).toHaveLength(1);
    up.letAllGo();
    expect((await held).status).toBe(200);
    // Sent with its length, the same 80 bytes fit.
    expect((await tool(server.port, rpc(80))).status).toBe(200);
  });

  test("ten chunked calls that are no model call, sent at once, all go: four fit the 128 MiB room at 32 MiB each, and the rest wait their turn", async () => {
    const up = provider();
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port);

    const answers = await Promise.all(
      Array.from({ length: 10 }, () => tool(server.port, rpc(80), true)),
    );

    expect(answers.map((answer) => answer.status)).toEqual(
      Array.from({ length: 10 }, () => 200),
    );
    expect(up.bodies).toHaveLength(10);
  });

  test("once 128 MiB is held for routes that are no model call, the next waits, chunked or not, while a model call goes; they go in once the room frees", async () => {
    const up = provider();
    const { auth, answer } = heldTools(up.port);
    const server = proxy(auth.url, up.port);
    const largest = rpc(32 * 1024 * 1024);
    const held = Array.from({ length: 4 }, () => tool(server.port, largest));
    await until(() => auth.asked.length === 4);

    const waiting = [
      tool(server.port, rpc(80)),
      tool(server.port, rpc(80), true),
    ];
    const call = await messages(server.port, tokenOf(), WIDE);
    await Bun.sleep(200);

    for (const one of waiting) expect(await settled(one)).toBe(false);
    expect(call.status).toBe(200);
    expect(auth.asked.filter(({ purpose }) => purpose === "mcp")).toHaveLength(
      4,
    );
    answer();
    for (const one of [...held, ...waiting]) {
      expect((await one).status).toBe(401);
    }
  });

  test("a 503 for its room's bytes ends its connection, however the given-up body came, and a call on a new connection is answered as its own", async () => {
    const up = provider();
    const { auth, answer } = heldTools(up.port);
    // A body with its length waits this long for room; a chunked one is
    // larger than the room and is answered at once.
    const lineHoldMs = { conversation: 200, first: 200, second: 200 };
    const server = proxy(auth.url, up.port, {
      bodyRooms: { other: 100 },
      lineHoldMs,
    });
    // All the room of the routes that are no model call.
    const held = tool(server.port, rpc(100));
    await until(() => auth.asked.length === 1);
    const body = rpc(80);
    const chunk = `50\r\n${body}\r\n`;
    const head = `POST /mcp/docs HTTP/1.1\r\nhost: proxy\r\nauthorization: Bearer ${tokenOf()}\r\n`;
    // The refused body whole, by its length and chunked, and one still owed
    // its last chunk when the 503 comes.
    const ways = [
      `${head}content-length: 80\r\n\r\n${body}`,
      `${head}transfer-encoding: chunked\r\n\r\n${chunk}0\r\n\r\n`,
      `${head}transfer-encoding: chunked\r\n\r\n${chunk}`,
    ];
    for (const refused of ways) {
      let got = "";
      let ended = false;
      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port: server.port,
        socket: {
          data(_, bytes) {
            got += new TextDecoder().decode(bytes);
          },
          end() {
            ended = true;
          },
          close() {
            ended = true;
          },
        },
      });
      socket.write(refused);
      await until(() => got.includes("\r\n\r\n"));
      expect(got).toStartWith("HTTP/1.1 503 Service Unavailable\r\n");
      expect(got).toContain("\r\nConnection: close\r\n");
      // Bun ends a connection whose answer says close: what is still owed
      // of the refused body can never be read as the next request.
      await until(() => ended);
      socket.end();
      expect((await messages(server.port, tokenOf())).status).toBe(200);
    }
    answer();
    expect((await held).status).toBe(401);
  });
});

describe("what the proxy's log tells apart", () => {
  type Line = { message: string; fields?: Record<string, unknown> };

  test("a 429 kept while the call is held, a 429 handed to the engine, a 503 at the hold's end and a 503 at the line's end are each their own line", async () => {
    const lines: Line[] = [];
    const logger = createProxyLogger("info", (line) =>
      lines.push(JSON.parse(line) as Line),
    );
    const refused = (retryAfter: string | null) =>
      new Response('{"type":"error","error":{"type":"rate_limit_error"}}', {
        status: 429,
        headers: retryAfter === null ? {} : { "retry-after": retryAfter },
      });
    // Kept: it names a wait that ends inside the hold. Handed on: its wait
    // ends past the hold.
    const up = provider([() => refused("1"), () => refused("6")]);
    let waits = false;
    const auth = authorizer(() =>
      waits ? waitInLine("second") : sessionGrant(up.port, "first"),
    );
    const server = proxy(auth.url, up.port, {
      lineHoldMs: { first: 5_000, second: 200 },
      logger,
      maxExchanges: 1,
    });

    const handed = await messages(server.port, tokenOf());
    expect(handed.status).toBe(429);
    await handed.text();
    up.hold();
    const held = messages(server.port, tokenOf());
    await until(() => up.bodies.length === 3);
    // The line's end: no slot within its hold.
    const lineEnd = await messages(server.port, tokenOf());
    expect(lineEnd.status).toBe(503);
    up.letAllGo();
    expect((await held).status).toBe(200);
    // The hold's end: a slot, and the authorizer's line never lets it go.
    waits = true;
    const holdEnd = await messages(server.port, tokenOf());
    expect(holdEnd.status).toBe(503);

    const routed = lines.filter((line) => line.message === "Credential route");
    const of429 = (caught: boolean) =>
      routed.filter(
        ({ fields }) => fields?.status === 429 && fields.caught === caught,
      );
    expect(of429(true)).toHaveLength(1);
    expect(of429(false)).toHaveLength(1);
    // Only a busy answer says whether it was kept.
    expect(
      routed.filter(
        ({ fields }) => fields?.status === 200 && "caught" in fields,
      ),
    ).toEqual([]);
    const ended = lines
      .filter((line) => line.message === "Credential route wait ended")
      .map(({ fields }) => ({ ended: fields?.ended, grade: fields?.grade }));
    expect(ended).toEqual([
      { ended: "line", grade: undefined },
      { ended: "hold", grade: "second" },
    ]);
  });
});

describe("the time to an answer's head", () => {
  test("a session call's usage report says how long its answer's head took, as digits, and nothing of the request or the answer", async () => {
    const marker = `marker-${randomBytes(8).toString("hex")}`;
    const up = provider([
      async () => {
        await Bun.sleep(80);
        return Response.json({
          id: "msg_1",
          model: "m-call",
          content: [{ type: "text", text: `answer-${marker}` }],
          usage: { input_tokens: 9, output_tokens: 3 },
        });
      },
    ]);
    const auth = authorizer(() => sessionGrant(up.port));
    const server = proxy(auth.url, up.port);

    const response = await messages(
      server.port,
      tokenOf(),
      `{"model":"m-call","messages":[{"role":"user","content":"${marker}"}]}`,
    );
    expect(await response.text()).toContain(marker);
    await until(() => auth.reports.some((report) => report.path === "/usage"));

    const usage = auth.reports.find((report) => report.path === "/usage");
    const took = usage?.headers["x-werft-first-header-ms"] ?? "";
    expect(took).toMatch(/^\d{1,9}$/);
    expect(Number(took)).toBeGreaterThanOrEqual(70);
    expect(Number(took)).toBeLessThan(5_000);
    for (const report of auth.reports) {
      expect(JSON.stringify(report)).not.toContain(marker);
    }
  });
});

describe("exchanges waiting past their client's count", () => {
  /**
   * One call on a connection of its own, as a worker opening many sends it.
   * Left open, the connection is the proxy's to close: `closedMs` says when.
   */
  async function rawCall(
    port: number,
    key: string,
    { leaveOpen = false } = {},
  ) {
    const startedAt = performance.now();
    let got = "";
    let closedAt: number | undefined;
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        data(_, bytes) {
          got += new TextDecoder().decode(bytes);
        },
        close() {
          closedAt = performance.now();
        },
      },
    });
    socket.write(
      `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${key}\r\ncontent-length: ${BODY.length}\r\n\r\n${BODY}`,
    );
    await until(() => /\r\n\r\n[\s\S]*\n$/.test(got), 10_000);
    if (!leaveOpen) socket.end();
    return {
      got,
      ms: performance.now() - startedAt,
      closedMs: () =>
        closedAt === undefined ? undefined : closedAt - startedAt,
    };
  }

  test("one client's calls past the wait room are answered 503 at once; those waiting, 503 with retry-after 1 at their hold's end", async () => {
    const up = provider();
    up.hold();
    const auth = authorizer(() => sessionGrant(up.port));
    const lineHoldMs = { conversation: 300, first: 300, second: 300 };
    const server = proxy(auth.url, up.port, {
      maxExchangesPerClient: 1,
      waitRoom: 3,
      lineHoldMs,
    });
    const key = tokenOf();
    const held = messages(server.port, key);
    await until(() => up.bodies.length === 1);

    const answers = await Promise.all(
      Array.from({ length: 6 }, () => rawCall(server.port, key)),
    );

    const refused = answers.filter(({ got }) =>
      got.endsWith("\r\n\r\nproxy is at its connection limit\n"),
    );
    const ended = answers.filter(({ got }) =>
      got.endsWith(
        "\r\n\r\nno slot came free while the exchange waited its turn; retry in a few seconds\n",
      ),
    );
    expect(refused).toHaveLength(3);
    expect(ended).toHaveLength(3);
    for (const { got, ms } of refused) {
      expect(got).toStartWith("HTTP/1.1 503 Service Unavailable\r\n");
      expect(got).toMatch(/\r\nretry-after: 1\r\n/i);
      expect(ms).toBeLessThan(150);
    }
    for (const { got, ms } of ended) {
      expect(got).toStartWith("HTTP/1.1 503 Service Unavailable\r\n");
      expect(got).toMatch(/\r\nretry-after: 1\r\n/i);
      between(ms, 300, 2_000);
    }
    expect(auth.asked).toHaveLength(1);
    up.letAllGo();
    expect((await held).status).toBe(200);
  });

  test("exchanges wait in the forward proxy's wait room: with its connections in it, the room's size in all waits and the rest are answered 503 at once", async () => {
    const room = createWaitRoom(3);
    const forward = await startEgressProxy({
      hostname: "127.0.0.1",
      logger: silent,
      maxConnections: 1,
      maxConnectionsPerClient: 1,
      policy: { allow: [], allowPrivate: [] },
      port: 0,
      waitRoom: room,
    });
    const sockets = await Promise.all(
      [0, 1].map(() =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: forward.port,
          socket: { data() {} },
        }),
      ),
    );
    try {
      await until(() => room.waiting === 1);
      const up = provider();
      up.hold();
      const auth = authorizer(() => sessionGrant(up.port));
      const lineHoldMs = { conversation: 300, first: 300, second: 300 };
      const server = proxy(auth.url, up.port, {
        maxExchangesPerClient: 1,
        waitRoom: room,
        lineHoldMs,
      });
      const key = tokenOf();
      const held = messages(server.port, key);
      await until(() => up.bodies.length === 1);

      const answers = await Promise.all(
        Array.from({ length: 4 }, () => rawCall(server.port, key)),
      );

      const refused = answers.filter(({ got }) =>
        got.endsWith("\r\n\r\nproxy is at its connection limit\n"),
      );
      expect(refused).toHaveLength(2);
      for (const { ms } of refused) expect(ms).toBeLessThan(150);
      for (const { ms } of answers.filter((one) => !refused.includes(one))) {
        between(ms, 300, 2_000);
      }
      expect(room.waiting).toBe(1);
      up.letAllGo();
      expect((await held).status).toBe(200);
    } finally {
      for (const socket of sockets) socket.end();
      forward.stop();
    }
  });

  test("a connection its worker leaves open after the 503 is closed by the proxy: at once when refused past the wait room, on the idle clock when its hold ended", async () => {
    const up = provider();
    up.hold();
    const auth = authorizer(() => sessionGrant(up.port));
    const lineHoldMs = { conversation: 300, first: 300, second: 300 };
    const server = proxy(auth.url, up.port, {
      maxExchangesPerClient: 1,
      waitRoom: 3,
      lineHoldMs,
      idleSeconds: 5,
    });
    const key = tokenOf();
    const held = messages(server.port, key);
    await until(() => up.bodies.length === 1);

    const answers = await Promise.all(
      Array.from({ length: 6 }, () =>
        rawCall(server.port, key, { leaveOpen: true }),
      ),
    );
    // The hold, the idle clock from the answer, and Bun's idle clock, which
    // ticks every 4 s: 5 s is two ticks, so past 4 s after the answer.
    await until(
      () => answers.every((one) => one.closedMs() !== undefined),
      300 + 5_000 + 4_000,
    );

    const refused = answers.filter(({ got }) =>
      got.endsWith("\r\n\r\nproxy is at its connection limit\n"),
    );
    const ended = answers.filter((one) => !refused.includes(one));
    expect(refused).toHaveLength(3);
    for (const one of refused) {
      expect(one.got).toMatch(/\r\nconnection: close\r\n/i);
      expect(one.closedMs()).toBeLessThan(150);
    }
    for (const one of ended) {
      expect(one.got).not.toMatch(/\r\nconnection: close\r\n/i);
      expect(one.closedMs()).toBeGreaterThan(300 + 4_000);
    }
    up.letAllGo();
    expect((await held).status).toBe(200);
  }, 15_000);
});
