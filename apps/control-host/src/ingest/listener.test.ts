import { describe, expect, test } from "bun:test";
import {
  type ContentMode,
  type IngestSizes,
  turnTraceId,
} from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { errorOf } from "../testing/api-error.ts";
import {
  attemptOf,
  authenticatorOf,
  batch,
  CountingDrops,
  post,
  RecordingSink,
  SESSION,
  TURN_TRACE,
  turnsOf,
} from "../testing/ingest.ts";
import { expectRefusal, recordingLogger } from "../testing/listener-refusal.ts";
import { valueMasker } from "./adapters.ts";
import { ForwardQueue } from "./forward-queue.ts";
import { createIngestHandler, type IngestLimits } from "./listener.ts";
import type { TurnTraceDirectory } from "./ports.ts";

const LIMITS: IngestLimits = {
  fencedGraceSec: 300,
  maxConcurrent: 8,
};

// The installation settings' defaults.
const SIZES: IngestSizes = {
  maxRequestBytes: 4 * 1024 * 1024,
  maxBytesPerMinute: 32 * 1024 * 1024,
  maxBytesPerTrace: 20 * 1024 * 1024,
};

const full = async (): Promise<ContentMode> => "full";

function setup(
  options: {
    limits?: Partial<IngestLimits>;
    sizes?: Partial<IngestSizes> | (() => Promise<IngestSizes>);
    contentMode?: () => Promise<ContentMode>;
    attempts?: Parameters<typeof authenticatorOf>[0];
    now?: () => number;
    turns?: TurnTraceDirectory;
  } = {},
) {
  const sink = new RecordingSink();
  const drops = new CountingDrops();
  const { logger, records } = recordingLogger();
  const { sizes } = options;
  const handler = createIngestHandler({
    authenticator: authenticatorOf(options.attempts ?? { tok: attemptOf() }),
    turns: options.turns ?? turnsOf([TURN_TRACE]),
    queue: new ForwardQueue(sink, drops),
    masker: valueMasker,
    drops,
    sizes:
      typeof sizes === "function"
        ? sizes
        : async () => ({ ...SIZES, ...sizes }),
    contentMode: options.contentMode ?? full,
    limits: { ...LIMITS, ...options.limits },
    logger,
    ...(options.now === undefined ? {} : { clock: { now: options.now } }),
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
  return { handler, sink, drops, flush, records };
}

describe("refusals", () => {
  const now = 10_000_000;
  const body = batch({});
  const slow = () =>
    new Request("http://ingest.test/v1/traces", {
      method: "POST",
      headers: {
        authorization: "Bearer tok",
        "content-type": "application/json",
      },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
        },
      }),
      duplex: "half",
    } as RequestInit);
  type Handler = (request: Request) => Promise<Response>;
  // Each status is the one this listener answered before the `/v1` shape.
  const cases: ReadonlyArray<{
    status: number;
    code: string;
    options?: Parameters<typeof setup>[0];
    send: (handler: Handler) => Promise<Response>;
  }> = [
    {
      status: 404,
      code: "NOT_FOUND",
      send: (h) =>
        h(new Request("http://ingest.test/v1/logs", { method: "POST" })),
    },
    {
      status: 405,
      code: "BAD_REQUEST",
      send: (h) => h(new Request("http://ingest.test/v1/traces")),
    },
    {
      status: 415,
      code: "BAD_REQUEST",
      send: (h) =>
        h(post(body, "tok", { "content-type": "application/x-protobuf" })),
    },
    {
      status: 415,
      code: "BAD_REQUEST",
      send: (h) => h(post(body, "tok", { "content-encoding": "gzip" })),
    },
    {
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      options: { limits: { maxConcurrent: 0 } },
      send: (h) => h(post(body)),
    },
    {
      status: 401,
      code: "UNAUTHORIZED",
      send: (h) =>
        h(
          new Request("http://ingest.test/v1/traces", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          }),
        ),
    },
    {
      status: 401,
      code: "UNAUTHORIZED",
      send: (h) => h(post(body, "other-session-token")),
    },
    {
      status: 409,
      code: "REQUEST_STALE",
      options: {
        now: () => now,
        attempts: {
          tok: attemptOf({
            fence: { state: "lost", lostAt: new Date(now - 301_000) },
          }),
        },
      },
      send: (h) => h(post(body)),
    },
    {
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
      options: { sizes: { maxRequestBytes: 16 } },
      send: (h) => h(post(body)),
    },
    {
      status: 503,
      code: "BACKEND_UNAVAILABLE",
      options: {
        sizes: async () => {
          throw new InstallationConfigUnavailableError(
            "trace_ingest_request_bytes",
          );
        },
      },
      send: (h) => h(post(body)),
    },
    {
      status: 408,
      code: "REQUEST_TIMEOUT",
      options: { limits: { bodyTimeoutMs: 50 } },
      send: (h) => h(slow()),
    },
    {
      status: 429,
      code: "RATE_LIMITED",
      options: { now: () => now, sizes: { maxBytesPerMinute: body.length } },
      send: async (h) => {
        await h(post(body));
        return h(post(body));
      },
    },
    {
      status: 400,
      code: "BAD_REQUEST",
      send: (h) => h(post("not json")),
    },
    {
      status: 500,
      code: "INTERNAL_ERROR",
      options: {
        turns: {
          traceIdsOf: async () => {
            throw new Error("the directory is gone");
          },
        },
      },
      send: (h) => h(post(body)),
    },
  ];

  test("each refusal keeps its status, in the /v1 shape, and its log line names the same request id", async () => {
    for (const { status, code, options, send } of cases) {
      const { handler, records } = setup(options);
      await expectRefusal(await send(handler), records, status, code);
    }
  });
});

describe("authentication and fence", () => {
  test("another session's credential, a missing one and a wrong one are refused", async () => {
    const { handler, sink } = setup();
    const unknown = await handler(post(batch({}), "other-session-token"));
    expect(unknown.status).toBe(401);
    const none = await handler(
      new Request("http://ingest.test/v1/traces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: batch({}),
      }),
    );
    expect(none.status).toBe(401);
    expect(sink.sent).toHaveLength(0);
  });

  test("an attempt that lost its fence is refused after the grace", async () => {
    const now = 10_000_000;
    const { handler, sink, flush } = setup({
      now: () => now,
      attempts: {
        tok: attemptOf({
          fence: { state: "lost", lostAt: new Date(now - 301_000) },
        }),
      },
    });
    expect((await handler(post(batch({})))).status).toBe(409);
    await flush();
    expect(sink.sent).toHaveLength(0);
  });

  test("inside the grace the data is taken and marked fenced", async () => {
    const now = 10_000_000;
    const { handler, sink, flush } = setup({
      now: () => now,
      attempts: {
        tok: attemptOf({
          fence: { state: "lost", lostAt: new Date(now - 60_000) },
        }),
      },
    });
    expect((await handler(post(batch({})))).status).toBe(200);
    await flush();
    expect(sink.sent[0]?.attributes["werft.fenced"]).toBe(true);
  });

  test("a held attempt's spans carry no fenced mark", async () => {
    const { handler, sink, flush } = setup();
    await handler(post(batch({})));
    await flush();
    expect("werft.fenced" in (sink.sent[0]?.attributes ?? {})).toBe(false);
  });
});

describe("trace id pinning", () => {
  test("a span outside this attempt's turns is dropped and counted", async () => {
    const { handler, sink, drops, flush } = setup();
    const foreign = turnTraceId(SESSION, 99);
    const response = await handler(
      post(batch({ traceId: foreign }, {}, { traceId: foreign })),
    );
    await flush();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      partialSuccess: { rejectedSpans: 2 },
    });
    expect(sink.sent).toHaveLength(1);
    expect(drops.counts.foreign_trace).toBe(2);
  });

  test("the same turn number in another session is a different trace id", () => {
    expect(turnTraceId("00000000-0000-4000-8000-000000000002", 1)).not.toBe(
      TURN_TRACE,
    );
  });
});

describe("limits", () => {
  test("a body over the ingest limit is refused with 413", async () => {
    const { handler } = setup({ sizes: { maxRequestBytes: 1024 } });
    const big = batch({
      attributes: [["gen_ai.tool.call.result", "x".repeat(4096)]],
    });
    expect((await handler(post(big))).status).toBe(413);
  });

  test("the request size setting takes a body of exactly its bytes and answers 413 one byte past it", async () => {
    const body = batch({});
    const at = setup({ sizes: { maxRequestBytes: body.length } });
    expect((await at.handler(post(body))).status).toBe(200);
    const under = setup({ sizes: { maxRequestBytes: body.length - 1 } });
    const refused = await under.handler(post(body));
    expect(refused.status).toBe(413);
    expect((await errorOf(refused)).code).toBe("PAYLOAD_TOO_LARGE");
  });

  test("each request is held to the settings as they stand then, not as the listener started", async () => {
    const body = batch({});
    let sizes: IngestSizes = { ...SIZES, maxRequestBytes: body.length - 1 };
    let reads = 0;
    const { handler } = setup({
      sizes: async () => {
        reads += 1;
        return sizes;
      },
    });
    expect((await handler(post(body))).status).toBe(413);
    sizes = { ...SIZES, maxRequestBytes: body.length };
    expect((await handler(post(body))).status).toBe(200);
    sizes = { ...sizes, maxBytesPerMinute: body.length };
    expect((await handler(post(body))).status).toBe(429);
    expect(reads).toBe(3);
  });

  test("while the settings cannot be read a request is answered 503 with Retry-After 30 and nothing is sent", async () => {
    const { handler, sink, flush } = setup({
      sizes: async () => {
        throw new InstallationConfigUnavailableError("trace_bytes_per_trace");
      },
    });
    const refused = await handler(post(batch({})));
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("30");
    await flush();
    expect(sink.sent).toHaveLength(0);
  });

  test("content goes on under full, and not under metadata or while the mode cannot be read", async () => {
    const content: [string, string][] = [
      ["gen_ai.tool.call.result", "secret answer"],
    ];
    const kept = async (contentMode: () => Promise<ContentMode>) => {
      const { handler, sink, flush } = setup({ contentMode });
      expect((await handler(post(batch({ attributes: content })))).status).toBe(
        200,
      );
      await flush();
      return "gen_ai.tool.call.result" in (sink.sent[0]?.attributes ?? {});
    };
    expect(await kept(full)).toBe(true);
    expect(await kept(async () => "metadata")).toBe(false);
    expect(
      await kept(async () => {
        throw new InstallationConfigUnavailableError("trace_content_mode");
      }),
    ).toBe(false);
  });

  test("a batch of nearly 4 MiB is accepted", async () => {
    const { handler, sink, flush } = setup();
    const body = batch({
      attributes: [["gen_ai.tool.call.result", "x".repeat(3.9 * 1024 * 1024)]],
    });
    expect(body.length).toBeLessThanOrEqual(SIZES.maxRequestBytes);
    expect((await handler(post(body))).status).toBe(200);
    await flush();
    expect(sink.sent).toHaveLength(1);
  });

  test("the per-minute setting takes its exact bytes, then answers 429 with Retry-After 60 at the minute's start", async () => {
    const now = 5_000_000;
    const body = batch({});
    const { handler, drops } = setup({
      now: () => now,
      sizes: { maxBytesPerMinute: body.length * 2 },
    });
    expect((await handler(post(body))).status).toBe(200);
    expect((await handler(post(body))).status).toBe(200);
    const limited = await handler(post(body));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await errorOf(limited)).code).toBe("RATE_LIMITED");
    expect(drops.counts.rate_limited).toBe(1);
  });

  test("past the per-minute byte cap the answer is 429 and the drop is counted", async () => {
    let now = 5_000_000;
    const body = batch({});
    const { handler, drops } = setup({
      now: () => now,
      sizes: { maxBytesPerMinute: body.length * 2 },
    });
    expect((await handler(post(body))).status).toBe(200);
    expect((await handler(post(body))).status).toBe(200);
    const limited = await handler(post(body));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(drops.counts.rate_limited).toBe(1);
    now += 61_000;
    expect((await handler(post(body))).status).toBe(200);
  });

  test("past the per-trace cap later spans lose content and say so", async () => {
    const { handler, sink, flush } = setup({
      sizes: { maxBytesPerTrace: 2000 },
    });
    const content: [string, string][] = [
      ["gen_ai.tool.call.result", "y".repeat(3000)],
    ];
    await handler(post(batch({ attributes: content })));
    await handler(post(batch({ attributes: content })));
    await flush();
    const [first, second] = sink.sent;
    expect(first?.attributes["gen_ai.tool.call.result"]).toBeDefined();
    expect("gen_ai.tool.call.result" in (second?.attributes ?? {})).toBe(false);
    expect(second?.attributes["werft.content_dropped"]).toBe(true);
  });

  test("a full queue drops spans and counts them", async () => {
    const drops = new CountingDrops();
    const stuck = { send: () => new Promise<void>(() => {}) };
    const queue = new ForwardQueue(stuck, drops, {
      maxQueuedSpans: 2,
      maxSpansPerSend: 1,
      sendTimeoutMs: 60_000,
    });
    const handler = createIngestHandler({
      authenticator: authenticatorOf({ tok: attemptOf() }),
      turns: turnsOf([TURN_TRACE]),
      queue,
      masker: valueMasker,
      drops,
      sizes: async () => SIZES,
      contentMode: full,
      limits: LIMITS,
      logger: recordingLogger().logger,
    });
    for (let i = 0; i < 5; i += 1) await handler(post(batch({})));
    expect(drops.counts.queue_full).toBeGreaterThan(0);
  });
});

describe("review findings", () => {
  test("a fence lost while the body was arriving is judged at the end", async () => {
    const now = 10_000_000;
    const answers = [
      attemptOf(),
      attemptOf({ fence: { state: "lost", lostAt: new Date(now - 400_000) } }),
    ];
    const sink = new RecordingSink();
    const drops = new CountingDrops();
    const handler = createIngestHandler({
      authenticator: { authenticate: async () => answers.shift() ?? null },
      turns: turnsOf([TURN_TRACE]),
      queue: new ForwardQueue(sink, drops),
      masker: valueMasker,
      drops,
      sizes: async () => SIZES,
      contentMode: full,
      limits: LIMITS,
      clock: { now: () => now },
      logger: recordingLogger().logger,
    });
    expect((await handler(post(batch({})))).status).toBe(409);
    expect(sink.sent).toHaveLength(0);
  });

  test("a body that does not finish in time is cut off", async () => {
    const { handler, sink } = setup({ limits: { bodyTimeoutMs: 50 } });
    const slow = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
      },
    });
    const response = await handler(
      new Request("http://ingest.test/v1/traces", {
        method: "POST",
        headers: {
          authorization: "Bearer tok",
          "content-type": "application/json",
        },
        body: slow,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(408);
    expect(sink.sent).toHaveLength(0);
  });

  test("the trace budget counts UTF-8 bytes, not UTF-16 units", async () => {
    const { handler, sink, flush } = setup({
      sizes: { maxBytesPerTrace: 4000 },
    });
    const korean: [string, string][] = [
      ["gen_ai.tool.call.result", "한".repeat(1200)],
    ];
    await handler(post(batch({ attributes: korean })));
    await handler(post(batch({ attributes: korean })));
    await flush();
    expect(sink.sent[1]?.attributes["werft.content_dropped"]).toBe(true);
  });

  test("a large shared resource is refused instead of multiplied by every span", async () => {
    const { handler } = setup();
    const body = batch(
      ...Array.from({ length: 50 }, () => ({
        resource: [["big", "r".repeat(64 * 1024)] as [string, string]],
      })),
    );
    expect((await handler(post(body))).status).toBe(400);
  });
});

describe("request shape", () => {
  test("only POST /v1/traces with application/json and no encoding", async () => {
    const { handler } = setup();
    const get = await handler(new Request("http://ingest.test/v1/traces"));
    expect(get.status).toBe(405);
    const other = await handler(
      new Request("http://ingest.test/v1/metrics", { method: "POST" }),
    );
    expect(other.status).toBe(404);
    const proto = await handler(
      post(batch({}), "tok", { "content-type": "application/x-protobuf" }),
    );
    expect(proto.status).toBe(415);
    const gzip = await handler(
      post(batch({}), "tok", { "content-encoding": "gzip" }),
    );
    expect(gzip.status).toBe(415);
    expect((await handler(post("not json"))).status).toBe(400);
  });
});
