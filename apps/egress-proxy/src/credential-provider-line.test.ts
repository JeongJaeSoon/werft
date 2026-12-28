import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import type { EgressPolicy } from "./policy.ts";

// A Messages call through the proxy while its provider holds calls back:
// held for its turn, its busy answer kept from the worker and the call asked for
// again, and a call no wait lets through answered as too large. The line's
// own rules are the authorizer's (packages/db/src/limits/provider-line.test.ts).

const AUTHORIZER_SECRET = randomBytes(24).toString("hex");
const WORKER_SECRET = `worker-${randomBytes(12).toString("hex")}`;
const silent = createProxyLogger("error", () => {});
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

type Asked = {
  line: string | null;
  uncachedBytes: string | null;
  exchangeId: string | null;
};
type Reported = {
  path: "/usage" | "/exchanges";
  op?: string;
  exchangeId: string;
  status: string | null;
  askedAgain: string | null;
  gives: string | null;
  errorType: string | null;
};

/** The provider: each answer in turn, the last one for every call after. */
function provider(answers: Array<() => Response>) {
  const bodies: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push(await request.text());
      const answer = answers[Math.min(bodies.length, answers.length) - 1];
      return answer?.() ?? new Response("no answer", { status: 500 });
    },
  });
  servers.push(server);
  return { port: server.port ?? 0, bodies };
}

const refused429 = (
  retryAfter: string | null,
  figures: { gives: string; free: string } = { gives: "50000", free: "0" },
  error: Record<string, unknown> = { type: "rate_limit_error" },
) =>
  new Response(JSON.stringify({ type: "error", error }), {
    status: 429,
    headers: {
      ...(retryAfter === null ? {} : { "retry-after": retryAfter }),
      "anthropic-ratelimit-input-tokens-limit": figures.gives,
      "anthropic-ratelimit-input-tokens-remaining": figures.free,
    },
  });
/** A provider's 5xx: its status, its retry-after if any, and its body. */
const failed5xx = (
  status: number,
  retryAfter: string | null,
  body = '{"type":"error","error":{"type":"overloaded_error"}}',
) =>
  new Response(body, {
    status,
    headers: retryAfter === null ? {} : { "retry-after": retryAfter },
  });
const answered = () =>
  Response.json({
    id: "msg_1",
    model: "m-call",
    usage: { input_tokens: 9, output_tokens: 3 },
  });

const waitInLine = (
  grade: "first" | "second",
  askAgainMs = 20,
  callerWaits = false,
) =>
  Response.json(
    {
      code: "BACKEND_UNAVAILABLE",
      message: "the call waits its turn",
      retryable: true,
      details: { reason_code: `provider_line_${grade}` },
    },
    {
      status: 503,
      headers: {
        "x-werft-ask-again-ms": String(askAgainMs),
        ...(callerWaits ? { "x-werft-line-caller-waits": "1" } : {}),
      },
    },
  );

/** The authorizer: `answer` for each grant question, by how many came before. */
function authorizer(answer: (asked: number) => Response) {
  const asked: Asked[] = [];
  const reported: Reported[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/usage" || path === "/exchanges") {
        const body = (await request.json()) as {
          op?: string;
          exchange_id: string;
        };
        reported.push({
          path,
          ...(body.op === undefined ? {} : { op: body.op }),
          exchangeId: body.exchange_id,
          status: request.headers.get("x-werft-provider-status"),
          askedAgain: request.headers.get("x-werft-provider-asked-again"),
          gives: request.headers.get("x-werft-provider-minute-input-tokens"),
          errorType: request.headers.get("x-werft-provider-error-type"),
        });
        return path === "/usage"
          ? Response.json({})
          : Response.json({ state: "open" }, { status: 201 });
      }
      await request.text();
      asked.push({
        line: request.headers.get("x-werft-provider-line"),
        uncachedBytes: request.headers.get("x-werft-uncached-request-bytes"),
        exchangeId: request.headers.get("x-werft-exchange-id"),
      });
      return answer(asked.length - 1);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, asked, reported };
}

const upstreamOf = (port: number) => ({
  url: `http://upstream.test:${port}/base`,
  headers: [["x-api-key", "provider-key"]],
});
/** A conversation turn's call granted, in `grade` when the authorizer keeps a line. */
const callGrant = (port: number, grade?: "first" | "second") =>
  Response.json({
    conversation_call_id: crypto.randomUUID(),
    upstream: upstreamOf(port),
    request_limits: {
      path: "/v1/messages",
      model: "m-call",
      max_tokens: 64,
      max_request_bytes: 100_000,
    },
    ...(grade === undefined ? {} : { provider_line: grade }),
  });
/** A session's call granted. */
const sessionGrant = (port: number, grade?: "first" | "second") =>
  Response.json({
    session_id: "sess-1",
    attempt_id: "att-1",
    upstream: upstreamOf(port),
    ...(grade === undefined ? {} : { provider_line: grade }),
  });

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
    authorizer: { url: authorizerUrl, token: AUTHORIZER_SECRET },
    hostname: "127.0.0.1",
    logger: silent,
    policy,
    port: 0,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
    undecidedHold: { ms: 0 },
    ...options,
  });
  servers.push(server);
  return server;
}

// Below the ephemeral range and never listened on. A port a stopped listener
// freed can be handed to the next listener of this process, and a connection
// it accepts is not a refusal.
const REFUSING_PORT = 1;
// A refusal comes back at once; a call still waiting after this was not
// refused (a host that drops the connection attempt), and fails the test here
// rather than at its timeout.
const REFUSAL_DEADLINE_MS = 2_000;

const BODY = '{"model":"m-call","max_tokens":64,"messages":[]}';
const messages = (
  port: number,
  body = BODY,
  path = "/provider/v1/messages",
  signal?: AbortSignal,
) =>
  fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    ...(signal === undefined ? {} : { signal }),
    headers: { "x-api-key": WORKER_SECRET },
    body,
  });

async function until(done: () => boolean, ms = 3_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

describe("a Messages call held for its turn in the provider's line", () => {
  test("a call told to wait is held and asks again when the answer says, not at an outage's pace, as the same exchange, and goes upstream once it is let go", async () => {
    const up = provider([answered]);
    const auth = authorizer((asked) =>
      asked < 2 ? waitInLine("second") : sessionGrant(up.port, "second"),
    );
    const server = proxy(auth.url, up.port);
    const startedAt = performance.now();

    const response = await messages(server.port);

    // Two waits of 20 ms; an outage's hold asks again after a second.
    expect(performance.now() - startedAt).toBeLessThan(900);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "msg_1" });
    expect(up.bodies).toEqual([BODY]);
    expect(auth.asked.map((ask) => ask.line)).toEqual(["1", "1", "1"]);
    expect(new Set(auth.asked.map((ask) => ask.exchangeId)).size).toBe(1);
    // Its later asks say how large its text is: nothing in it is marked
    // for the provider's cache.
    expect(auth.asked.map((ask) => ask.uncachedBytes)).toEqual([
      null,
      String("m-call".length),
      String("m-call".length),
    ]);
  });

  test("a call with a part marked for the provider's cache tells no size, and a call that is not a Messages call stands in no line", async () => {
    const up = provider([answered]);
    const auth = authorizer((asked) =>
      asked === 0 ? waitInLine("first") : sessionGrant(up.port, "first"),
    );
    const server = proxy(auth.url, up.port);
    const marked =
      '{"model":"m","system":[{"type":"text","text":"s","cache_control":{"type":"ephemeral"}}]}';
    expect((await messages(server.port, marked)).status).toBe(200);
    expect(auth.asked.map((ask) => ask.uncachedBytes)).toEqual([null, null]);

    const counting = authorizer(() => sessionGrant(up.port));
    const other = proxy(counting.url, up.port);
    await messages(other.port, BODY, "/provider/v1/messages/count_tokens");
    expect(counting.asked.map((ask) => ask.line)).toEqual([null]);
  });

  test("the hold ends by the call's grade: a second-grade call still waiting is answered 503 that says why, while a first-grade call asked at the same moment is still held", async () => {
    const up = provider([answered]);
    const lineHoldMs = { first: 900, second: 250 };
    const second = authorizer(() => waitInLine("second"));
    const first = authorizer(() => waitInLine("first"));
    const startedAt = performance.now();
    const held = {
      second: messages(proxy(second.url, up.port, { lineHoldMs }).port),
      first: messages(proxy(first.url, up.port, { lineHoldMs }).port),
    };
    let firstDone = false;
    void held.first.then(() => {
      firstDone = true;
    });

    const refused = await held.second;

    const secondMs = performance.now() - startedAt;
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(await refused.text()).toContain("provider_line");
    expect(secondMs).toBeGreaterThanOrEqual(lineHoldMs.second - 30);
    expect(secondMs).toBeLessThan(lineHoldMs.first - 200);
    expect(firstDone).toBe(false);
    expect((await held.first).status).toBe(503);
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(
      lineHoldMs.first - 30,
    );
    expect(up.bodies).toEqual([]);
  });

  test("a call whose caller waits its turn itself is answered 429 at once, with its grade and when to ask again, and is never held", async () => {
    const up = provider([answered]);
    const auth = authorizer(() => waitInLine("second", 2_500, true));
    const lineHoldMs = { first: 2_000, second: 2_000 };
    const startedAt = performance.now();

    const waiting = await messages(
      proxy(auth.url, up.port, { lineHoldMs }).port,
    );

    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(waiting.status).toBe(429);
    expect(waiting.headers.get("x-werft-provider-line")).toBe("second");
    expect(waiting.headers.get("retry-after")).toBe("3");
    expect(await waiting.text()).toContain("provider_line");
    expect(auth.asked).toHaveLength(1);
    expect(up.bodies).toEqual([]);
    // Its 429 is the line's, not the provider's: no report keeps it as a
    // provider's 429 (noteThrottle) or moves its row (providerCallHeldBack).
    await Bun.sleep(100);
    expect(auth.reported).toEqual([]);
  });
});

describe("the time a call stood in its provider's line, in the proxy's log", () => {
  const MARKER = "line-wait-body-marker";
  const marked = `{"model":"m-call","max_tokens":64,"messages":[{"role":"user","content":"${MARKER}"}]}`;
  /** The proxy's log lines that say `message`, parsed. */
  const recorded = () => {
    const lines: string[] = [];
    const logger = createProxyLogger("info", (line) => lines.push(line));
    const said = (message: string) =>
      lines.filter((line) => JSON.parse(line).message === message);
    return { logger, lines, said };
  };
  const fieldsOf = (line: string | undefined) =>
    (JSON.parse(line ?? "{}") as { fields?: Record<string, unknown> }).fields;

  test("a call let go after its wait says its grade and the milliseconds on the route line it already has, and the line holds no name beyond the fixed ones: nothing of the request's body, headers or key", async () => {
    const up = provider([answered]);
    const auth = authorizer((asked) =>
      asked < 2 ? waitInLine("second") : sessionGrant(up.port, "second"),
    );
    const { logger, lines, said } = recorded();
    const server = proxy(auth.url, up.port, { logger });

    expect((await messages(server.port, marked)).status).toBe(200);

    expect(said("Credential route")).toHaveLength(1);
    const fields = fieldsOf(said("Credential route")[0]);
    expect(
      Object.keys(JSON.parse(said("Credential route")[0] ?? "{}")),
    ).toEqual([
      "timestamp",
      "level",
      "message",
      "session_id",
      "attempt_id",
      "exchange_id",
      "fields",
    ]);
    expect(Object.keys(fields ?? {}).sort()).toEqual([
      "client",
      "host",
      "line_grade",
      "line_wait_ms",
      "port",
      "purpose",
      "status",
    ]);
    expect(fields).toMatchObject({ line_grade: "second", status: 200 });
    // Two waits of 20 ms.
    expect(fields?.line_wait_ms).toBeGreaterThanOrEqual(30);
    expect(fields?.line_wait_ms).toBeLessThan(900);
    expect(Number.isInteger(fields?.line_wait_ms)).toBe(true);
    const text = lines.join("\n");
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain("provider-key");
    expect(text).not.toContain("x-api-key");
  });

  test("a call that never waited adds no wait to its route line", async () => {
    const up = provider([answered]);
    const auth = authorizer(() => sessionGrant(up.port, "first"));
    const { logger, said } = recorded();
    const server = proxy(auth.url, up.port, { logger });

    expect((await messages(server.port)).status).toBe(200);

    const fields = fieldsOf(said("Credential route")[0]);
    expect(fields).toBeDefined();
    expect(Object.keys(fields ?? {})).not.toContain("line_wait_ms");
    expect(Object.keys(fields ?? {})).not.toContain("line_grade");
  });

  test("a hold that runs out says how long the call stood on the wait-ended line it already has", async () => {
    const up = provider([answered]);
    const lineHoldMs = { first: 900, second: 250 };
    const auth = authorizer(() => waitInLine("second"));
    const { logger, said } = recorded();
    const server = proxy(auth.url, up.port, { logger, lineHoldMs });

    expect((await messages(server.port, marked)).status).toBe(503);

    const ended = said("Credential route wait ended");
    expect(ended).toHaveLength(1);
    const fields = fieldsOf(ended[0]);
    expect(Object.keys(fields ?? {}).sort()).toEqual([
      "client",
      "ended",
      "grade",
      "line_grade",
      "line_wait_ms",
    ]);
    expect(fields).toMatchObject({
      ended: "hold",
      grade: "second",
      line_grade: "second",
    });
    expect(fields?.line_wait_ms).toBeGreaterThanOrEqual(lineHoldMs.second - 60);
    expect(fields?.line_wait_ms).toBeLessThan(lineHoldMs.first);
    expect(up.bodies).toEqual([]);
  });
});

describe("the provider's 429 on a call out of the line", () => {
  test("a 429 with a wait in seconds is kept from the worker: reported as asked again with how many in a row, and the same body sent again as a new exchange once the line lets the call go; the worker sees the one answer", async () => {
    const up = provider([
      () => refused429("1"),
      () => refused429("1"),
      answered,
    ]);
    const auth = authorizer(() => callGrant(up.port, "first"));
    const server = proxy(auth.url, up.port);

    const response = await messages(server.port);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "msg_1" });
    expect(up.bodies).toEqual([BODY, BODY, BODY]);
    expect(auth.asked.map((ask) => ask.line)).toEqual(["1", "1", "1"]);
    expect(new Set(auth.asked.map((ask) => ask.exchangeId)).size).toBe(3);
    await until(() => auth.reported.length === 3);
    expect(
      auth.reported.map(({ status, askedAgain, gives }) => ({
        status,
        askedAgain,
        gives,
      })),
    ).toEqual([
      { status: "429", askedAgain: "1", gives: "50000" },
      { status: "429", askedAgain: "2", gives: "50000" },
      { status: null, askedAgain: null, gives: null },
    ]);
    // Each report names the exchange its call went as.
    expect(auth.reported.map((report) => report.exchangeId)).toEqual(
      auth.asked.map((ask) => ask.exchangeId as string),
    );
  }, 15_000);

  test("a session's call so answered is released in the ledger and opened again as the new exchange", async () => {
    const up = provider([() => refused429("1"), answered]);
    const auth = authorizer(() => sessionGrant(up.port, "second"));
    const server = proxy(auth.url, up.port);

    expect((await messages(server.port)).status).toBe(200);

    expect(up.bodies).toEqual([BODY, BODY]);
    const [firstAsk, secondAsk] = auth.asked.map((ask) => ask.exchangeId);
    expect(firstAsk).not.toBe(secondAsk);
    await until(() => auth.reported.some((report) => report.path === "/usage"));
    expect(
      auth.reported
        .filter((report) => report.path === "/exchanges")
        .map(({ op, exchangeId, status }) => ({ op, exchangeId, status })),
    ).toEqual([
      { op: "open", exchangeId: firstAsk as string, status: null },
      { op: "release", exchangeId: firstAsk as string, status: "429" },
      { op: "open", exchangeId: secondAsk as string, status: null },
    ]);
  }, 15_000);

  test("a 429 is handed to the worker as it came, and reported as before, when its wait would end past the hold, and when the grant names no grade (its authorizer keeps no line)", async () => {
    for (const [name, retryAfter, grade] of [
      ["past the hold", "5", "second"],
      ["no line kept", "1", undefined],
    ] as const) {
      const up = provider([() => refused429(retryAfter), answered]);
      const auth = authorizer(() => callGrant(up.port, grade));
      const server = proxy(auth.url, up.port, {
        lineHoldMs: { conversation: 2_000, first: 2_000, second: 2_000 },
      });

      const response = await messages(server.port);

      expect([name, response.status]).toEqual([name, 429]);
      expect([name, response.headers.get("retry-after")]).toEqual([
        name,
        retryAfter,
      ]);
      expect([name, up.bodies.length]).toEqual([name, 1]);
      expect([name, auth.asked.length]).toEqual([name, 1]);
      await until(() => auth.reported.length === 1);
      expect([
        name,
        auth.reported[0]?.status,
        auth.reported[0]?.askedAgain,
      ]).toEqual([name, "429", null]);
    }
  });

  test("a call asked for again that is not let go before its hold ends is answered the 503 of a waiting call, not the 429 the worker never saw", async () => {
    const up = provider([() => refused429("1")]);
    const auth = authorizer((asked) =>
      asked === 0 ? callGrant(up.port, "second") : waitInLine("second", 100),
    );
    const server = proxy(auth.url, up.port, {
      lineHoldMs: { conversation: 1_600, first: 1_600, second: 1_600 },
    });

    const response = await messages(server.port);

    expect(response.status).toBe(503);
    expect(await response.text()).toContain("provider_line");
    expect(up.bodies).toHaveLength(1);
    expect(auth.asked.length).toBeGreaterThan(1);
    expect(auth.reported.map((report) => report.askedAgain)).toEqual(["1"]);
  }, 15_000);
});

describe("the provider's busy answer that names no wait in seconds, its 529 and its busy 503", () => {
  test("each is kept from the worker and the call asked for again a second later; the report names the status the provider sent, asked again, and the type a 503's body named", async () => {
    for (const [name, busy, status, errorType] of [
      ["429, no retry-after", () => refused429(null), "429", null],
      [
        "429, retry-after a date",
        () => refused429("Wed, 21 Oct 2026 07:28:00 GMT"),
        "429",
        null,
      ],
      ["529", () => failed5xx(529, null), "529", null],
      ["503 with retry-after", () => failed5xx(503, "1", "busy"), "503", null],
      [
        "503 overloaded_error",
        () => failed5xx(503, null),
        "503",
        "overloaded_error",
      ],
      [
        "503 rate_limit_error",
        () =>
          failed5xx(
            503,
            null,
            '{"type":"error","error":{"type":"rate_limit_error"}}',
          ),
        "503",
        "rate_limit_error",
      ],
    ] as const) {
      const up = provider([busy, answered]);
      const auth = authorizer(() => callGrant(up.port, "second"));
      const server = proxy(auth.url, up.port);
      const startedAt = performance.now();

      const response = await messages(server.port);

      expect([name, response.status]).toEqual([name, 200]);
      expect([name, performance.now() - startedAt >= 950]).toEqual([
        name,
        true,
      ]);
      expect([name, up.bodies]).toEqual([name, [BODY, BODY]]);
      await until(() => auth.reported.length === 2);
      expect([
        name,
        auth.reported.map(({ status, askedAgain, errorType }) => ({
          status,
          askedAgain,
          errorType,
        })),
      ]).toEqual([
        name,
        [
          { status, askedAgain: "1", errorType },
          { status: null, askedAgain: null, errorType: null },
        ],
      ]);
    }
  }, 30_000);

  test("a run of 529s longer than a call's tries ends in the provider's 200: the worker sees that one answer, and the session's call stays one call, released and opened again for each", async () => {
    const up = provider([
      () => failed5xx(529, null),
      () => failed5xx(529, null),
      () => failed5xx(529, null),
      () => failed5xx(529, null),
      answered,
    ]);
    const auth = authorizer(() => sessionGrant(up.port, "first"));
    const server = proxy(auth.url, up.port);

    const response = await messages(server.port);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "msg_1" });
    expect(up.bodies).toEqual([BODY, BODY, BODY, BODY, BODY]);
    await until(() => auth.reported.some((report) => report.path === "/usage"));
    expect(
      auth.reported
        .filter((report) => report.path === "/exchanges")
        .map(({ op, status }) => ({ op, status })),
    ).toEqual([
      { op: "open", status: null },
      { op: "release", status: "529" },
      { op: "open", status: null },
      { op: "release", status: "529" },
      { op: "open", status: null },
      { op: "release", status: "529" },
      { op: "open", status: null },
      { op: "release", status: "529" },
      { op: "open", status: null },
    ]);
  }, 30_000);

  test("a session's busy 503 is released in the ledger with the type its body named", async () => {
    const up = provider([() => failed5xx(503, null), answered]);
    const auth = authorizer(() => sessionGrant(up.port, "second"));
    const server = proxy(auth.url, up.port);

    expect((await messages(server.port)).status).toBe(200);

    await until(() => auth.reported.some((report) => report.path === "/usage"));
    expect(
      auth.reported
        .filter((report) => report.op === "release")
        .map(({ status, errorType }) => ({ status, errorType })),
    ).toEqual([{ status: "503", errorType: "overloaded_error" }]);
  }, 15_000);

  test("a 403 is handed on as it came and reported with the type its body named, or with none when something in front of the provider wrote it", async () => {
    for (const [body, errorType] of [
      [
        '{"type":"error","error":{"type":"permission_error"}}',
        "permission_error",
      ],
      ["<html>blocked</html>", null],
    ] as const) {
      const up = provider([() => failed5xx(403, null, body)]);
      const auth = authorizer(() => callGrant(up.port, "second"));
      const server = proxy(auth.url, up.port);

      const response = await messages(server.port);

      expect(response.status).toBe(403);
      expect(await response.text()).toBe(body);
      expect(up.bodies.length).toBe(1);
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]).toMatchObject({ status: "403", errorType });
    }
  });

  test("a 503 that neither says when to come back nor names the overload or a rate limit is a failure: handed to the worker as it came, body and all, once, and reported as before", async () => {
    for (const [name, body, errorType] of [
      [
        "api_error",
        '{"type":"error","error":{"type":"api_error"}}',
        "api_error",
      ],
      ["not JSON", "upstream connect error", null],
      ["no error type", '{"type":"error"}', null],
    ] as const) {
      const up = provider([() => failed5xx(503, null, body), answered]);
      const auth = authorizer(() => callGrant(up.port, "second"));
      const server = proxy(auth.url, up.port);

      const response = await messages(server.port);

      expect([name, response.status]).toEqual([name, 503]);
      expect([name, await response.text()]).toEqual([name, body]);
      expect([name, up.bodies.length]).toEqual([name, 1]);
      expect([name, auth.asked.length]).toEqual([name, 1]);
      await until(() => auth.reported.length === 1);
      expect([
        name,
        auth.reported[0]?.status,
        auth.reported[0]?.askedAgain,
        auth.reported[0]?.errorType,
      ]).toEqual([name, "503", null, errorType]);
    }
  });
});

describe("a call no wait lets through", () => {
  test("a 429 that shows the provider's whole minute free is answered as too large at once: a 413 reported as that, the call not sent again, though the request carries a cache mark", async () => {
    const up = provider([
      () => refused429("20", { gives: "50000", free: "50000" }),
      answered,
    ]);
    const auth = authorizer(() => callGrant(up.port, "first"));
    const server = proxy(auth.url, up.port);
    const marked =
      '{"model":"m-call","max_tokens":64,"system":[{"type":"text","text":"s","cache_control":{"type":"ephemeral"}}]}';

    const response = await messages(server.port, marked);

    expect(response.status).toBe(413);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).toMatchObject({
      type: "error",
      error: { type: "request_too_large" },
    });
    expect(up.bodies).toHaveLength(1);
    await until(() => auth.reported.length === 1);
    expect(auth.reported[0]).toMatchObject({ status: "413", askedAgain: null });
  });

  test("the same figures from a provider still raising what it gives a new account say nothing of the size: the 429 is kept and the call asked for again", async () => {
    const up = provider([
      () =>
        refused429(
          "1",
          { gives: "50000", free: "50000" },
          {
            type: "rate_limit_error",
            details: { error_code: "ramp_limit_exceeded" },
          },
        ),
      answered,
    ]);
    const auth = authorizer(() => callGrant(up.port, "first"));
    const server = proxy(auth.url, up.port);

    expect((await messages(server.port)).status).toBe(200);

    expect(up.bodies).toHaveLength(2);
    expect(auth.reported[0]).toMatchObject({ status: "429", askedAgain: "1" });
  }, 15_000);

  test("a waiting call the authorizer refuses as too large is answered 413 and never sent", async () => {
    const up = provider([answered]);
    const auth = authorizer((asked) =>
      asked === 0
        ? waitInLine("first")
        : Response.json(
            {
              code: "FORBIDDEN",
              message: "larger than all its provider gives in a minute",
              retryable: false,
              details: { reason_code: "provider_request_too_large" },
            },
            { status: 403 },
          ),
    );
    const server = proxy(auth.url, up.port);

    const response = await messages(server.port);

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error: { type: "request_too_large" },
    });
    expect(up.bodies).toEqual([]);
    expect(auth.asked).toHaveLength(2);
  });
});

describe("an authorizer's 503: refused for good, or an outage", () => {
  const OUTAGE_LOG = "Egress authorizer unreachable";
  const logged = () => {
    const lines: string[] = [];
    const logger = createProxyLogger("info", (line) => lines.push(line));
    return { logger, lines };
  };
  const answered503 = (body: Record<string, unknown>) => () =>
    Response.json(
      { code: "BACKEND_UNAVAILABLE", message: "no judge", ...body },
      { status: 503 },
    );

  test("retryable false with a reason is refused for good: no retry in its words or headers, and no outage logged", async () => {
    const up = provider([answered]);
    const auth = authorizer(
      answered503({
        retryable: false,
        details: { reason_code: "judge_unavailable" },
      }),
    );
    const { logger, lines } = logged();
    const server = proxy(auth.url, up.port, { logger });

    const response = await messages(server.port);

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
    const words = await response.text();
    expect(words).toContain("judge_unavailable");
    expect(words).toContain("asking again does not change it");
    expect(words).not.toMatch(/retry/i);
    expect(lines.filter((line) => line.includes(OUTAGE_LOG))).toEqual([]);
    expect(auth.asked).toHaveLength(1);
    expect(up.bodies).toEqual([]);
  });

  test("a 503 that does not say retryable false, as an older authorizer's, stays an outage: retry, and logged", async () => {
    for (const body of [
      {},
      { details: { reason_code: "judge_unavailable" } },
      { retryable: false },
    ]) {
      const up = provider([answered]);
      const auth = authorizer(answered503(body));
      const { logger, lines } = logged();
      const server = proxy(auth.url, up.port, { logger });

      const response = await messages(server.port);

      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).not.toBeNull();
      expect(await response.text()).toContain(
        "authorizer_unreachable: egress authorizer unreachable",
      );
      expect(lines.filter((line) => line.includes(OUTAGE_LOG))).toHaveLength(1);
    }
  });

  test("retryable false with a reason code no log may carry (upper case, a space, past 64 characters) stays an outage", async () => {
    for (const reason of [
      "Judge_unavailable",
      "judge unavailable",
      `j${"a".repeat(64)}`,
    ]) {
      const up = provider([answered]);
      const auth = authorizer(
        answered503({ retryable: false, details: { reason_code: reason } }),
      );
      const { logger, lines } = logged();
      const server = proxy(auth.url, up.port, { logger });

      const response = await messages(server.port);

      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).not.toBeNull();
      expect(await response.text()).toContain("authorizer_unreachable");
      expect(lines.filter((line) => line.includes(OUTAGE_LOG))).toHaveLength(1);
    }
  });

  test("the /v1 503 an authorizer fails with, retryable false and no reason, stays an outage: retry, and logged", async () => {
    const up = provider([answered]);
    const auth = authorizer(() =>
      Response.json(
        {
          error: {
            code: "BACKEND_UNAVAILABLE",
            message: "Authorization unavailable",
            retryable: false,
            request_id: crypto.randomUUID(),
            details: null,
          },
        },
        { status: 503 },
      ),
    );
    const { logger, lines } = logged();
    const server = proxy(auth.url, up.port, { logger });

    const response = await messages(server.port);

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).not.toBeNull();
    expect(await response.text()).toContain(
      "authorizer_unreachable: egress authorizer unreachable",
    );
    expect(lines.filter((line) => line.includes(OUTAGE_LOG))).toHaveLength(1);
    expect(auth.asked).toHaveLength(1);
    expect(up.bodies).toEqual([]);
  });

  test("an authorizer no connection reaches is an outage: retry, and logged", async () => {
    const up = provider([answered]);
    const { logger, lines } = logged();
    const server = proxy(`http://127.0.0.1:${REFUSING_PORT}`, up.port, {
      logger,
    });

    const response = await messages(
      server.port,
      BODY,
      "/provider/v1/messages",
      AbortSignal.timeout(REFUSAL_DEADLINE_MS),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).not.toBeNull();
    expect(await response.text()).toContain("authorizer_unreachable");
    expect(lines.filter((line) => line.includes(OUTAGE_LOG))).toHaveLength(1);
    expect(up.bodies).toEqual([]);
  });
});
