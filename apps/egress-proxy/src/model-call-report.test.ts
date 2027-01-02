import {
  afterEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { randomBytes } from "node:crypto";
import { startModelCallFakes } from "@werft-ai/testkit/fakes/model-calls";
import { startCredentialProxy } from "./credential.ts";
import type { EgressGrant } from "./credential-grant.ts";
import { drainThenStop } from "./drain.ts";
import { createProxyLogger } from "./logger.ts";
import {
  createModelCallReporter,
  modelCallRecord,
} from "./model-call-report.ts";

// What the control host is told of how each model call ended, through the
// routes the calls take. What it keeps of that is
// packages/db/src/limits/model-calls.test.ts.

const AUTHORIZER_SECRET = randomBytes(24).toString("hex");
const PROVIDER_SECRET = randomBytes(24).toString("hex");
const MARKER = `marker-${randomBytes(8).toString("hex")}`;
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  setSystemTime();
  for (const server of servers.splice(0)) server.stop(true);
});

type Sent = Record<string, unknown> & { exchange_id: string };
type Answer = () => Response | Promise<Response>;

const event = (type: string, more: object = {}) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const STARTED = event("message_start", {
  message: { model: "m-answered", usage: { input_tokens: 9 } },
});
const DELTA = event("content_block_delta", {
  delta: { type: "text_delta", text: MARKER },
});
const stream = (body: BodyInit) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
/** A stream that sends `text` and then stays open, or breaks once `at`. */
const opened = (text: string, then?: "breaks", at?: Promise<void>) =>
  stream(
    new ReadableStream({
      async pull(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        await (at ?? Bun.sleep(30));
        if (then === "breaks") return controller.error(new Error("gone"));
        await new Promise(() => {});
      },
    }),
  );
const whole = () => stream(STARTED + DELTA + event("message_stop"));
const refused = (
  status: number,
  headers: Record<string, string> = {},
  type = "api_error",
) =>
  Response.json(
    { type: "error", error: { type, message: `${MARKER} ${PROVIDER_SECRET}` } },
    { status, headers },
  );

const LIMITS = {
  path: "/v1/messages",
  model: "m-call",
  max_tokens: 64,
  max_request_bytes: 100_000,
};
const SESSION = { session_id: "sess-1", attempt_id: "att-1" };

/** A proxy between a provider giving `answers` in turn and a control host. */
function stack(
  answers: Answer[],
  options: {
    grant?: Record<string, unknown>;
    upstreamPort?: number;
    takes?: () => Response | Promise<Response>;
    maxWaiting?: number;
  } = {},
) {
  const fakes = startModelCallFakes({
    answers,
    credential: PROVIDER_SECRET,
    grant: { ...SESSION, ...options.grant },
    takes: options.takes,
    upstreamHost: "upstream.test",
    upstreamPort: options.upstreamPort,
  });
  servers.push(fakes);
  const { bearers, calls, money, port, url: authorizerUrl } = fakes;
  const lines: string[] = [];
  const logger = createProxyLogger("debug", (line) => lines.push(line));
  const reporter = createModelCallReporter({
    authorizerUrl,
    token: AUTHORIZER_SECRET,
    logger,
    ...(options.maxWaiting === undefined
      ? {}
      : { maxWaiting: options.maxWaiting }),
  });
  const server = startCredentialProxy({
    authorizer: { url: authorizerUrl, token: AUTHORIZER_SECRET },
    hostname: "127.0.0.1",
    logger,
    policy: {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port }],
    },
    port: 0,
    reportModelCall: reporter,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
  });
  servers.push(server);
  const call = (
    path = "/provider/v1/messages",
    signal: AbortSignal | null = null,
    more: object = {},
  ) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: "POST",
      signal,
      headers: { "x-api-key": `wst_${randomBytes(18).toString("hex")}` },
      // The judgment route takes its caller's as a bearer alone.
      ...(path.startsWith("/decisions")
        ? {
            headers: {
              authorization: `Bearer wec_${randomBytes(18).toString("hex")}`,
            },
          }
        : {}),
      body: JSON.stringify({
        model: "m-call",
        max_tokens: 64,
        messages: [{ role: "user", content: MARKER }],
        ...more,
      }),
    });
  return { bearers, call, calls, lines, money, reporter, server };
}

async function until(done: () => boolean, ms = 5_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

/** The one record of one call answered so. */
async function recordOf(
  answer: Answer,
  options: Parameters<typeof stack>[1] = {},
) {
  const it = stack([answer], options);
  const response = await it.call();
  await response.text().catch(() => undefined);
  await until(() => it.calls.length > 0);
  await Bun.sleep(30);
  expect(it.calls).toHaveLength(1);
  return { ...it, record: it.calls[0] as Sent };
}

describe("how a model call ended", () => {
  test("a whole answer succeeded, under the model that answered and the proxy's own bearer", async () => {
    const { bearers, record } = await recordOf(whole);
    expect(bearers).toEqual([`Bearer ${AUTHORIZER_SECRET}`]);
    expect(record).toEqual({
      ...SESSION,
      exchange_id: expect.any(String),
      model: "m-answered",
      ended_as: "succeeded",
      http_status: 200,
      stream_error: null,
      provider_request_id: null,
      provider_message_id: null,
      tokens: {
        input_tokens: 9,
        output_tokens: expect.any(Number),
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      first_header_ms: expect.any(Number),
      duration_ms: expect.any(Number),
      ended_ago_ms: expect.any(Number),
      dropped: 0,
    });
  });

  test("an answer that is no stream succeeded once its body came whole", async () => {
    const { record } = await recordOf(() => Response.json({ id: "msg_1" }));
    expect(record).toMatchObject({ ended_as: "succeeded", http_status: 200 });
  });

  test.each([
    [400, "error", {}],
    [401, "error", {}],
    [403, "error", {}],
    [404, "error", {}],
    [429, "busy", {}],
    [500, "error", {}],
    [503, "error", {}],
    [503, "busy", { "retry-after": "1" }],
    [529, "busy", {}],
  ] as const)(
    "a %d is told as %s with its status",
    async (status, as, headers) => {
      const { record } = await recordOf(() => refused(status, headers));
      expect(record).toMatchObject({
        ended_as: as,
        http_status: status,
        stream_error: null,
        model: "m-call",
      });
    },
  );

  test("the provider's number for the request is told of a success and of a failure, from either header and from no other", async () => {
    const numbered = (headers: Record<string, string>) => async () => {
      const response = whole();
      for (const [name, value] of Object.entries(headers)) {
        response.headers.set(name, value);
      }
      return response;
    };
    for (const [answer, id] of [
      [numbered({ "request-id": "req_01Ab" }), "req_01Ab"],
      [numbered({ "x-request-id": "b1-9f" }), "b1-9f"],
      [numbered({ "request-id": "req_1", "x-request-id": "b" }), "req_1"],
      [numbered({ "cf-ray": "8a1b" }), null],
      [numbered({ "request-id": `req_${PROVIDER_SECRET}` }), null],
      [() => refused(500, { "request-id": "req_500" }), "req_500"],
      [() => refused(503, { "x-request-id": "req-503" }), "req-503"],
    ] as const) {
      const { record } = await recordOf(answer);
      expect(record.provider_request_id).toBe(id);
    }
  });

  test("the message's own number is told of a stream and of a plain answer, and of no error", async () => {
    const begun = (id: unknown) =>
      event("message_start", { message: { id, model: "m-answered" } });
    const longest = "m".repeat(128);
    for (const [answer, id] of [
      [() => stream(begun("msg_01-Ab") + event("message_stop")), "msg_01-Ab"],
      [() => opened(begun("msg_cut") + DELTA, "breaks"), "msg_cut"],
      [() => stream(begun(longest)), longest],
      [() => stream(begun(`${longest}m`)), null],
      [() => stream(begun("msg.1")), null],
      [() => stream(begun(7)), null],
      [() => stream(begun(`msg_${PROVIDER_SECRET}`)), null],
      [() => Response.json({ id: "msg_1", model: "m" }), "msg_1"],
      [() => Response.json({ id: "msg 1", model: "m" }), null],
      [() => Response.json({ id: "msg_1" }, { status: 500 }), null],
    ] as const) {
      const { record } = await recordOf(answer);
      expect(record.provider_message_id).toBe(id);
    }
  });

  test("a successful answer's four token counts are told, and none of an error", async () => {
    const tokens = {
      input_tokens: 1,
      output_tokens: 2,
      cache_creation_input_tokens: 3,
      cache_read_input_tokens: 4,
    };
    for (const [status, told] of [
      [200, tokens],
      [500, null],
    ] as const) {
      const { record } = await recordOf(() =>
        Response.json({ id: "msg_1", model: "m", usage: tokens }, { status }),
      );
      expect(record.tokens).toEqual(told);
    }
  });

  test("a 503 whose body names the overload is busy", async () => {
    const { record } = await recordOf(() =>
      refused(503, {}, "overloaded_error"),
    );
    expect(record.ended_as).toBe("busy");
  });

  test("a 429 the caller is told is too large keeps the provider's status", async () => {
    const it = stack(
      [
        () =>
          refused(429, {
            "anthropic-ratelimit-input-tokens-limit": "50000",
            "anthropic-ratelimit-input-tokens-remaining": "50000",
          }),
      ],
      { grant: { provider_line: "first" } },
    );
    expect((await it.call()).status).toBe(413);
    await until(() => it.calls.length === 1);
    expect(it.calls[0]).toMatchObject({ ended_as: "busy", http_status: 429 });
  });

  test("a provider no connection reaches is unreached, with no status and no first answer", async () => {
    // Below the ephemeral range and never listened on.
    const { record } = await recordOf(whole, { upstreamPort: 1 });
    expect(record).toMatchObject({
      ended_as: "unreached",
      http_status: null,
      first_header_ms: null,
    });
  });

  test.each([
    ["closed before its last event", () => stream(STARTED + DELTA), null],
    ["broken off", () => opened(STARTED, "breaks"), null],
    [
      "with an error in it",
      () =>
        stream(
          STARTED +
            event("error", {
              error: { type: "overloaded_error", message: MARKER },
            }),
        ),
      "overloaded_error",
    ],
    [
      "with an error whose type is no name",
      () => stream(STARTED + event("error", { error: { type: MARKER } })),
      "other",
    ],
    [
      "with an error that names nothing",
      () => stream(STARTED + event("error")),
      "other",
    ],
  ])("a stream %s is broken", async (_, answer, streamError) => {
    const { record } = await recordOf(answer);
    expect(record).toMatchObject({
      ended_as: "broken",
      http_status: 200,
      stream_error: streamError,
      first_header_ms: expect.any(Number),
    });
  });

  test("a caller that hangs up cuts the call, before its answer and inside it", async () => {
    const it = stack([
      () => new Promise<Response>(() => {}),
      () => opened(STARTED),
    ]);
    const before = new AbortController();
    const waiting = it.call(undefined, before.signal).catch(() => null);
    await Bun.sleep(80);
    before.abort();
    await waiting;
    await until(() => it.calls.length === 1);
    const inside = new AbortController();
    const response = await it.call(undefined, inside.signal);
    inside.abort();
    await response.text().catch(() => undefined);
    await until(() => it.calls.length === 2);
    expect(it.calls).toMatchObject([
      { ended_as: "cut", http_status: null, first_header_ms: null },
      { ended_as: "cut", http_status: 200 },
    ]);
  });

  test("a caller that hangs up at the last event leaves a call that succeeded", async () => {
    const it = stack([() => opened(STARTED + event("message_stop"))]);
    const caller = new AbortController();
    const response = await it.call(undefined, caller.signal);
    await response.body?.getReader().read();
    caller.abort();
    await until(() => it.calls.length === 1);
    expect(it.calls[0]).toMatchObject({ ended_as: "succeeded" });
  });

  test("an answer Werft itself will not hand on is cut, not the provider's failure", async () => {
    const { record } = await recordOf(
      () =>
        new Response(Bun.gzipSync(new TextEncoder().encode("{}")), {
          headers: { "content-encoding": "gzip" },
        }),
    );
    expect(record).toMatchObject({ ended_as: "cut", http_status: 200 });
  });
});

describe("which calls are told", () => {
  test("every try is a record of its own: the one the proxy asked again, and the one the engine did", async () => {
    const kept = stack([() => refused(429, { "retry-after": "0" }), whole], {
      grant: { provider_line: "first" },
    });
    const once = await kept.call();
    expect(once.status).toBe(200);
    await once.text();
    const engine = stack([() => refused(500), whole]);
    for (const status of [500, 200]) {
      const response = await engine.call();
      expect(response.status).toBe(status);
      await response.text();
    }
    for (const [it, first] of [
      [kept, "busy"],
      [engine, "error"],
    ] as const) {
      await until(() => it.calls.length === 2);
      expect(it.calls.map((call) => call.ended_as).sort()).toEqual(
        [first, "succeeded"].sort(),
      );
      expect(new Set(it.calls.map((call) => call.exchange_id)).size).toBe(2);
    }
  });

  const judgment = { billing_ref: "ref-judgment", purpose: "judgment" };
  test.each([
    ["a session's", SESSION, undefined, {}],
    [
      "a session title's",
      { request_limits: LIMITS },
      undefined,
      { ...SESSION, title: true },
    ],
    [
      "a conversation's",
      {
        billing_ref: "ref-conversation",
        reserved_call: true,
        purpose: "provider",
        request_limits: LIMITS,
      },
      undefined,
      { billing_ref: "ref-conversation" },
    ],
    [
      "a judgment's",
      { ...judgment, ledger: true },
      "/decisions/v1/decisions",
      { billing_ref: "ref-judgment" },
    ],
  ] as const)(
    "%s call is told with whose it is and its times, answered or failed before an answer",
    async (_, grant, path, whose) => {
      const headRead = Promise.withResolvers<void>();
      const slow = async () => {
        await Bun.sleep(60);
        return opened(STARTED, "breaks", headRead.promise);
      };
      // Fields of a session are not said beside a billing ref.
      const own =
        "billing_ref" in grant
          ? { session_id: undefined, attempt_id: undefined, ...grant }
          : grant;
      for (const upstreamPort of [undefined, 1]) {
        const it = stack([slow], {
          grant: own,
          ...(upstreamPort === undefined ? {} : { upstreamPort }),
        });
        const response = await it.call(path);
        // From the head as read here, however late it came.
        await Bun.sleep(30);
        headRead.resolve();
        await response.text().catch(() => undefined);
        await until(() => it.calls.length === 1);
        const [record] = it.calls;
        expect(record).toMatchObject(whose);
        const { first_header_ms: first, duration_ms: took } = record as Sent;
        if (upstreamPort === undefined) {
          expect(first).toBeGreaterThanOrEqual(50);
          expect(took).toBeGreaterThanOrEqual(Number(first) + 20);
        } else {
          expect(first).toBeNull();
          expect(took).toBeGreaterThanOrEqual(0);
        }
      }
    },
  );

  test("a call its caller ended is told only if any of it went out", () => {
    const told: string[] = [];
    const call = modelCallRecord(
      {
        exchangeId: "ex-1",
        grant: { headers: [] as [string, string][] } as EgressGrant,
        model: "m-call",
        sentAt: performance.now(),
      },
      (_, { ended_as }) => told.push(ended_as),
    );
    call.unanswered({ ended: true, held: false, sent: false });
    expect(told).toEqual([]);
    call.unanswered({ ended: true, held: false, sent: true });
    expect(told).toEqual(["cut"]);
  });

  test("counting tokens is no model call", async () => {
    const it = stack([() => Response.json({ input_tokens: 5 })]);
    const response = await it.call("/provider/v1/messages/count_tokens");
    expect(response.status).toBe(200);
    await response.text();
    await Bun.sleep(50);
    expect(it.calls).toEqual([]);
  });
});

test.each([
  ["answered whole", whole, "succeeded", "m-answered"],
  ["answered with no usage", () => refused(500), "error", "m-call"],
  ["broken off unmetered", () => opened(DELTA, "breaks"), "broken", "m-call"],
] as const)(
  "a request is decoded once through its limits, its domain list, the line, a second try, the ledger and the record: %s",
  async (_, answer, ended_as, model) => {
    const it = stack([() => refused(429, { "retry-after": "0" }), answer], {
      grant: {
        provider_line: "first",
        request_limits: LIMITS,
        web_search: { allowed_domains: ["docs.example"] },
      },
    });
    const parse = spyOn(JSON, "parse");
    try {
      const response = await it.call("/provider/v1/messages", null, {
        tools: [{ type: "web_search_20250305", name: "web_search" }],
      });
      await response.text().catch(() => undefined);
      await until(() => it.calls.length === 2);
      // What the ledger is told follows the record.
      await Bun.sleep(100);
      const decoded = parse.mock.calls.filter(([text]) =>
        String(text).includes('"max_tokens":64'),
      );
      expect(decoded).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
    expect(it.calls.find((call) => call.ended_as !== "busy")).toMatchObject({
      ended_as,
      model,
    });
  },
);

test("a wall clock set back during the call makes no time negative", async () => {
  const { record } = await recordOf(async () => {
    setSystemTime(new Date(Date.now() - 3_600_000));
    await Bun.sleep(40);
    return whole();
  });
  for (const field of ["first_header_ms", "duration_ms", "ended_ago_ms"]) {
    expect(record[field]).toBeGreaterThanOrEqual(0);
    expect(record[field]).toBeLessThan(5_000);
  }
});

test("nothing of the question, the answer, the provider's error or a key is told or logged", async () => {
  for (const answer of [
    whole,
    () => refused(500),
    () => refused(503),
    () =>
      stream(
        STARTED +
          event("error", { error: { type: MARKER, message: PROVIDER_SECRET } }),
      ),
  ]) {
    const { calls, lines } = await recordOf(answer);
    for (const text of [JSON.stringify(calls), lines.join("\n")]) {
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(PROVIDER_SECRET);
      expect(text).not.toContain(AUTHORIZER_SECRET);
    }
  }
});

describe("a control host that does not take the records", () => {
  test.each([
    ["never answers", () => new Promise<Response>(() => {})],
    ["fails", () => new Response(null, { status: 503 })],
    ["is from before them", () => new Response(null, { status: 404 })],
  ])(
    "one that %s slows no call and changes nothing the ledger is told",
    async (_, takes) => {
      const it = stack([whole], { takes });
      const startedAt = performance.now();
      for (let call = 0; call < 6; call += 1) {
        const response = await it.call();
        expect(response.status).toBe(200);
        expect(await response.text()).toContain("message_stop");
      }
      // A report's own timeout is five seconds.
      expect(performance.now() - startedAt).toBeLessThan(3_000);
      await until(() => it.money.length === 12);
      expect(it.money.filter((said) => said === "open")).toHaveLength(6);
      expect(it.money.filter((said) => said === "usage")).toHaveLength(6);
    },
  );

  test("one from before them is asked once for each record", async () => {
    const it = stack([whole], {
      takes: () => new Response(null, { status: 404 }),
    });
    await (await it.call()).text();
    await until(() => it.calls.length === 1);
    await Bun.sleep(1_200);
    expect(it.calls).toHaveLength(1);
  });

  test("past the most it holds new records are dropped, and the next one taken says how many", async () => {
    let away = true;
    const it = stack([whole], {
      maxWaiting: 2,
      takes: () => new Response(null, { status: away ? 503 : 200 }),
    });
    for (let call = 0; call < 5; call += 1) {
      await (await it.call()).text();
      await Bun.sleep(30);
    }
    const refusedOnes = it.calls.length;
    away = false;
    await until(() => it.calls.length === refusedOnes + 2);
    expect(
      it.calls
        .slice(refusedOnes)
        .reduce((sum, call) => sum + Number(call.dropped), 0),
    ).toBe(3);
  });
});

test("a call that ends while the proxy drains is told whole, with both of its numbers", async () => {
  const last = Promise.withResolvers<void>();
  const encoder = new TextEncoder();
  const it = stack([
    () => {
      const answer = stream(
        new ReadableStream({
          async start(controller) {
            const message = { id: "msg_late", model: "m-answered" };
            controller.enqueue(
              encoder.encode(event("message_start", { message })),
            );
            await last.promise;
            controller.enqueue(encoder.encode(event("message_stop")));
            controller.close();
          },
        }),
      );
      answer.headers.set("request-id", "req_late");
      return answer;
    },
  ]);
  const response = await it.call();
  const text = response.text();
  const stopping = drainThenStop({
    credential: it.server,
    forward: {
      drain: async () => undefined,
      open: () => 0,
      stop: () => undefined,
    },
    logger: createProxyLogger("error", () => undefined),
  });
  expect(it.calls).toEqual([]);
  last.resolve();
  await stopping;
  await text;
  await it.reporter.settled();
  expect(it.calls).toMatchObject([
    {
      ended_as: "succeeded",
      provider_request_id: "req_late",
      provider_message_id: "msg_late",
    },
  ]);
});

test("the calls a stopping proxy cut are told before it settles", async () => {
  const it = stack([() => opened(STARTED)]);
  const response = await it.call();
  it.server.stop();
  await response.text().catch(() => undefined);
  await it.reporter.settled();
  expect(it.calls).toMatchObject([{ ended_as: "cut", http_status: 200 }]);
});
