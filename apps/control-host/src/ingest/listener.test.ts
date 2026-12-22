import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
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
  CountingAuthenticator,
  CountingDrops,
  leaseHeaders,
  newLease,
  post,
  RecordingSink,
  RUNTIME_BEARER,
  RUNTIME_PREVIOUS_BEARER,
  RUNTIME_TOKEN,
  runtimeLaneOf,
  SESSION,
  TURN_TRACE,
  type TurnRow,
  TurnTable,
  turnsOf,
} from "../testing/ingest.ts";
import { expectRefusal, recordingLogger } from "../testing/listener-refusal.ts";
import { valueMasker } from "./adapters.ts";
import { ForwardQueue } from "./forward-queue.ts";
import { createIngestHandler, type IngestLimits } from "./listener.ts";
import type {
  AttemptAuthenticator,
  ConversationRuntimeLane,
  ConversationTurnHolders,
  TurnTraceDirectory,
} from "./ports.ts";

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
    conversationRuntime?: ConversationRuntimeLane;
    authenticator?: AttemptAuthenticator;
  } = {},
) {
  const sink = new RecordingSink();
  const drops = new CountingDrops();
  const { logger, records } = recordingLogger();
  const { sizes } = options;
  const handler = createIngestHandler({
    authenticator:
      options.authenticator ??
      authenticatorOf(options.attempts ?? { tok: attemptOf() }),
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
    ...(options.conversationRuntime === undefined
      ? {}
      : { conversationRuntime: options.conversationRuntime }),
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
    // The conversation runtime's lane: its bearer with no lease, a turn not
    // its own, no turn, and one that ended too long ago.
    {
      status: 400,
      code: "BAD_REQUEST",
      options: { conversationRuntime: runtimeLaneOf(new TurnTable()) },
      send: (h) => h(post(body, RUNTIME_BEARER)),
    },
    ...(
      [
        [403, "FORBIDDEN", { state: "queued" }],
        [404, "NOT_FOUND", undefined],
        [409, "REQUEST_STALE", { state: "ended", lostForMs: 300_001 }],
      ] as const
    ).map(([status, code, row]) => {
      const lease = newLease();
      const table = new TurnTable();
      if (row !== undefined) table.add(lease, row);
      return {
        status,
        code,
        options: { conversationRuntime: runtimeLaneOf(table) },
        send: (h: Handler) =>
          h(post(body, RUNTIME_BEARER, leaseHeaders(lease))),
      };
    }),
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

describe("conversation runtime lane", () => {
  const traceOf = (turnId: string) =>
    createHash("sha256")
      .update(`werft.conversation_turn:${turnId}`)
      .digest("hex")
      .slice(0, 32);
  const IDENTITY_KEYS = [
    "werft.workspace_id",
    "werft.agent_id",
    "werft.conversation_turn_id",
    "gen_ai.conversation.id",
  ] as const;
  /** The identity a turn's row stamps on each of its spans. */
  const stampedOf = (row: TurnRow | undefined, turnId: string) => {
    if (row === undefined) throw new Error("the turn has no row");
    return {
      "werft.workspace_id": row.workspaceId,
      "werft.agent_id": row.agentId,
      "werft.conversation_turn_id": turnId,
      "gen_ai.conversation.id": row.conversationId,
    };
  };

  // One turn's row (none when `row` is null), the runtime's lane over it,
  // and a session credential `tok` whose lookups are counted.
  function lane(
    row: Partial<Omit<TurnRow, "lease">> | null = {},
    options: Parameters<typeof setup>[0] = {},
  ) {
    const lease = newLease();
    const table = new TurnTable();
    const added = row === null ? undefined : table.add(lease, row);
    const authenticator = new CountingAuthenticator({ tok: attemptOf() });
    const env = setup({
      authenticator,
      conversationRuntime: runtimeLaneOf(table),
      ...options,
    });
    const send = (
      body: string,
      headers: Record<string, string> = leaseHeaders(lease),
      token = RUNTIME_BEARER,
    ) => env.handler(post(body, token, headers));
    return {
      ...env,
      lease,
      table,
      row: added,
      authenticator,
      send,
      trace: traceOf(lease.turnId),
    };
  }

  test("B22 a lease naming another process than the bearer's own writes no span, before the turn's row is read", async () => {
    const lease = newLease();
    const table = new TurnTable();
    table.add(lease, {});
    const asked: unknown[] = [];
    let own = false;
    const { handler, sink, flush } = setup({
      conversationRuntime: {
        ...runtimeLaneOf(table),
        usedByOwn: async (token, runtimeId) => {
          asked.push([token, runtimeId]);
          return own;
        },
      },
    });
    const send = () =>
      handler(
        post(
          batch({ traceId: traceOf(lease.turnId) }),
          RUNTIME_BEARER,
          leaseHeaders(lease),
        ),
      );

    const refused = await send();
    await flush();
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({ code: "FORBIDDEN" });
    expect(sink.sent).toEqual([]);
    expect(table.reads).toBe(0);
    expect(asked).toEqual([[RUNTIME_TOKEN, lease.runtimeId]]);

    // The process the bearer was given to goes on as before.
    own = true;
    expect((await send()).status).toBe(200);
    await flush();
    expect(sink.sent).toHaveLength(1);
  });

  test("A1 a held turn's span is taken and stamped from the turn's row alone", async () => {
    const { send, sink, flush, row, lease, trace } = lane();
    const response = await send(batch({ traceId: trace }));
    await flush();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(sink.sent).toHaveLength(1);
    const stamped = stampedOf(row, lease.turnId);
    expect(sink.sent[0]?.attributes).toEqual(stamped);
    expect(sink.sent[0]?.resource).toEqual({
      ...stamped,
      "werft.conversation_runtime_id": lease.runtimeId,
    });
  });

  test("A2 a span of another turn's trace or a session's is dropped and counted, the turn's own kept", async () => {
    const { send, sink, drops, flush, trace } = lane();
    const response = await send(
      batch(
        { traceId: trace },
        { traceId: traceOf(randomUUID()) },
        { traceId: turnTraceId(SESSION, 1) },
      ),
    );
    await flush();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      partialSuccess: { rejectedSpans: 2 },
    });
    expect(sink.sent.map((span) => span.traceId)).toEqual([trace]);
    expect(drops.counts).toEqual({ foreign_trace: 2 });
  });

  test("A3 A4 another runtime id or another lease id is refused 403", async () => {
    for (const field of ["runtimeId", "leaseId"] as const) {
      const { send, sink, flush, lease, trace } = lane();
      const response = await send(
        batch({ traceId: trace }),
        leaseHeaders({ ...lease, [field]: randomUUID() }),
      );
      await flush();
      expect([field, response.status]).toEqual([field, 403]);
      expect(sink.sent).toHaveLength(0);
    }
  });

  test("A5 a turn still queued is refused 403, A6 no turn 404", async () => {
    const queued = lane({ state: "queued" });
    expect((await queued.send(batch({ traceId: queued.trace }))).status).toBe(
      403,
    );
    const none = lane(null);
    expect((await none.send(batch({ traceId: none.trace }))).status).toBe(404);
  });

  test("A7 A8 a turn ended 300,000 ms ago is taken, one ended 300,001 ms ago refused 409", async () => {
    const cases = [
      [300_000, 200, 1],
      [300_001, 409, 0],
    ] as const;
    for (const [lostForMs, status, sent] of cases) {
      const { send, sink, flush, trace } = lane({ state: "ended", lostForMs });
      const response = await send(batch({ traceId: trace }));
      await flush();
      expect([lostForMs, response.status, sink.sent.length]).toEqual([
        lostForMs,
        status,
        sent,
      ]);
    }
  });

  test("A9 a turn lost past the grace while the body arrived is refused at the second ask", async () => {
    const lease = newLease();
    const table = new TurnTable();
    table.add(lease);
    const turns: ConversationTurnHolders = {
      holdOf: async (asked, token) => {
        const hold = await table.holdOf(asked, token);
        table.add(lease, { state: "ended", lostForMs: 300_001 });
        return hold;
      },
    };
    const { handler, sink } = setup({
      conversationRuntime: { ...runtimeLaneOf(table), turns },
    });
    const response = await handler(
      post(
        batch({ traceId: traceOf(lease.turnId) }),
        RUNTIME_BEARER,
        leaseHeaders(lease),
      ),
    );
    expect(response.status).toBe(409);
    expect(table.reads).toBe(2);
    expect(sink.sent).toHaveLength(0);
  });

  test("A10 the runtime's bearer with no lease or one header not a UUID is 400, and no row is read", async () => {
    const { send, table, lease, trace } = lane();
    const body = batch({ traceId: trace });
    const statuses = [(await send(body, {})).status];
    for (const field of ["turnId", "runtimeId", "leaseId"] as const) {
      statuses.push(
        (await send(body, leaseHeaders({ ...lease, [field]: "not-a-uuid" })))
          .status,
      );
    }
    expect(statuses).toEqual([400, 400, 400, 400]);
    expect(table.reads).toBe(0);
  });

  test("A11 a lease under no bearer or an unknown one is 401, and no row is read", async () => {
    const { handler, send, table, lease, trace } = lane();
    const body = batch({ traceId: trace });
    const none = await handler(
      new Request("http://ingest.test/v1/traces", {
        method: "POST",
        headers: { "content-type": "application/json", ...leaseHeaders(lease) },
        body,
      }),
    );
    const unknown = await send(body, leaseHeaders(lease), "unknown-bearer");
    expect([none.status, unknown.status]).toEqual([401, 401]);
    expect(table.reads).toBe(0);
  });

  test("A12 a session credential with a lease writes only its session's traces", async () => {
    const { send, sink, drops, flush, table, trace } = lane();
    const response = await send(batch({ traceId: trace }), undefined, "tok");
    await flush();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      partialSuccess: { rejectedSpans: 1 },
    });
    expect(sink.sent).toHaveLength(0);
    expect(drops.counts).toEqual({ foreign_trace: 1 });
    expect(table.reads).toBe(0);
  });

  test("A13 identity the runtime sends is replaced on span and resource and removed from events and links", async () => {
    const { send, sink, flush, row, lease, trace } = lane();
    const forged: [string, string][] = IDENTITY_KEYS.map((key) => [
      key,
      randomUUID(),
    ]);
    await send(
      batch({
        traceId: trace,
        attributes: forged,
        eventAttributes: forged,
        linkAttributes: forged,
        resource: forged,
      }),
    );
    await flush();
    const span = sink.sent[0];
    const stamped = stampedOf(row, lease.turnId);
    expect(span?.attributes).toEqual(stamped);
    expect(span?.resource).toEqual({
      ...stamped,
      "werft.conversation_runtime_id": lease.runtimeId,
    });
    expect(span?.events[0]?.attributes).toEqual({});
    expect(span?.links[0]?.attributes).toEqual({});
  });

  test("A14 the runtime's spans carry no content though the installation takes it, a session's do", async () => {
    const { send, sink, flush, trace } = lane();
    const content: [string, string][] = [
      ["gen_ai.input.messages", "what the user wrote"],
    ];
    await send(
      batch({ traceId: trace, attributes: content, statusMessage: "failed" }),
    );
    await send(
      batch({ attributes: content, statusMessage: "failed" }),
      undefined,
      "tok",
    );
    await flush();
    const [runtime, session] = sink.sent;
    expect("gen_ai.input.messages" in (runtime?.attributes ?? {})).toBe(false);
    expect(runtime?.status).toEqual({ code: 2 });
    expect(session?.attributes["gen_ai.input.messages"]).toBe(
      "what the user wrote",
    );
    expect(session?.status).toEqual({ code: 2, message: "failed" });
  });

  test("A15 with no runtime lane its bearer is an unknown credential", async () => {
    const { handler } = setup();
    const lease = newLease();
    const response = await handler(
      post(
        batch({ traceId: traceOf(lease.turnId) }),
        RUNTIME_BEARER,
        leaseHeaders(lease),
      ),
    );
    expect(response.status).toBe(401);
  });

  test("A16 the bearer being rotated out is taken, one a character off is not", async () => {
    const { send, trace } = lane();
    const body = batch({ traceId: trace });
    const previous = await send(body, undefined, RUNTIME_PREVIOUS_BEARER);
    const off = await send(body, undefined, `${RUNTIME_BEARER.slice(0, -1)}X`);
    expect([previous.status, off.status]).toEqual([200, 401]);
  });

  test("a lease taken under one token takes that token's spans and refuses another live token's 403", async () => {
    const { send, sink, flush, trace } = lane({ tokenId: RUNTIME_TOKEN.id });
    const body = batch({ traceId: trace });
    const own = await send(body, undefined, RUNTIME_BEARER);
    const other = await send(body, undefined, RUNTIME_PREVIOUS_BEARER);
    await flush();
    expect([own.status, other.status]).toEqual([200, 403]);
    expect(sink.sent).toHaveLength(1);
  });

  test("A17 one turn past the per-minute bytes is 429 while another turn is taken", async () => {
    const now = 7_000_000;
    const first = newLease();
    const second = newLease();
    const table = new TurnTable();
    table.add(first);
    table.add(second);
    const body = (lease: typeof first) =>
      batch({ traceId: traceOf(lease.turnId) });
    const { handler } = setup({
      now: () => now,
      sizes: { maxBytesPerMinute: body(first).length },
      conversationRuntime: runtimeLaneOf(table),
    });
    const send = (lease: typeof first) =>
      handler(post(body(lease), RUNTIME_BEARER, leaseHeaders(lease)));
    const statuses = [
      (await send(first)).status,
      (await send(first)).status,
      (await send(second)).status,
    ];
    expect(statuses).toEqual([200, 429, 200]);
  });

  test("A18 a span's link reaches the collector as sent", async () => {
    const { send, sink, flush, trace } = lane();
    await send(batch({ traceId: trace }));
    await flush();
    expect(sink.sent[0]?.links[0]).toMatchObject({
      traceId: TURN_TRACE,
      spanId: "00000000000000ff",
    });
  });

  test("A19 child spans of the turn's trace are taken with no content", async () => {
    const { send, sink, flush, trace } = lane();
    const response = await send(
      batch(
        {
          traceId: trace,
          parentSpanId: "00000000000000aa",
          attributes: [["gen_ai.tool.call.arguments", '{"q":"thread"}']],
        },
        { traceId: trace, parentSpanId: "00000000000000aa" },
      ),
    );
    await flush();
    expect(response.status).toBe(200);
    expect(sink.sent.map((span) => span.parentSpanId)).toEqual([
      "00000000000000aa",
      "00000000000000aa",
    ]);
    expect(
      sink.sent.some((span) => "gen_ai.tool.call.arguments" in span.attributes),
    ).toBe(false);
  });

  test("A20 a turn id in upper case finds the turn and its one trace, stamped in lower case", async () => {
    const { send, sink, flush, lease, trace } = lane();
    const upper = lease.turnId.toUpperCase();
    const response = await send(
      batch({ traceId: trace }, { traceId: traceOf(upper) }),
      leaseHeaders({ ...lease, turnId: upper }),
    );
    await flush();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      partialSuccess: { rejectedSpans: 1 },
    });
    expect(sink.sent.map((span) => span.traceId)).toEqual([trace]);
    expect(sink.sent[0]?.attributes["werft.conversation_turn_id"]).toBe(
      lease.turnId,
    );
  });

  test("A21 a turn id in upper case shares the turn's per-minute bytes", async () => {
    const now = 7_000_000;
    const lease = newLease();
    const table = new TurnTable();
    table.add(lease);
    const body = batch({ traceId: traceOf(lease.turnId) });
    const { handler } = setup({
      now: () => now,
      sizes: { maxBytesPerMinute: body.length },
      conversationRuntime: runtimeLaneOf(table),
    });
    const lower = await handler(
      post(body, RUNTIME_BEARER, leaseHeaders(lease)),
    );
    const upper = await handler(
      post(
        body,
        RUNTIME_BEARER,
        leaseHeaders({ ...lease, turnId: lease.turnId.toUpperCase() }),
      ),
    );
    expect([lower.status, upper.status]).toEqual([200, 429]);
  });

  test("A22 a turn ended 300,001 ms ago under another lease is 403, not 409", async () => {
    const { send, lease, trace } = lane({ state: "ended", lostForMs: 300_001 });
    const response = await send(
      batch({ traceId: trace }),
      leaseHeaders({ ...lease, leaseId: randomUUID() }),
    );
    expect(response.status).toBe(403);
  });

  test("A23 no answer carries the row's workspace, agent or conversation id", async () => {
    const table = new TurnTable();
    const held = newLease();
    const stale = newLease();
    const queued = newLease();
    const rows = [
      table.add(held),
      table.add(stale, { state: "ended", lostForMs: 300_001 }),
      table.add(queued, { state: "queued" }),
    ];
    const { handler } = setup({ conversationRuntime: runtimeLaneOf(table) });
    const answers: [number, string][] = [];
    for (const lease of [held, stale, queued, newLease()]) {
      const response = await handler(
        post(
          batch({ traceId: traceOf(lease.turnId) }),
          RUNTIME_BEARER,
          leaseHeaders(lease),
        ),
      );
      answers.push([response.status, await response.text()]);
    }
    expect(answers.map(([status]) => status)).toEqual([200, 409, 403, 404]);
    for (const [, text] of answers) {
      for (const row of rows) {
        for (const id of [row.workspaceId, row.agentId, row.conversationId]) {
          expect(text).not.toContain(id);
        }
      }
    }
  });

  test("S1 S2 the bearer alone picks the lane, both asks go to it, and a refusal never reaches the other", async () => {
    const credentials = {
      runtime: RUNTIME_BEARER,
      previous: RUNTIME_PREVIOUS_BEARER,
      session: "tok",
      unknown: "unknown-bearer",
    } as const;
    // (credential, lease headers) -> [session lookups, turn reads, status].
    // `not_held` is another runtime's turn.
    const expected = {
      runtime: {
        valid: [0, 2, 200],
        none: [0, 0, 400],
        not_uuid: [0, 0, 400],
        not_held: [0, 1, 403],
      },
      previous: {
        valid: [0, 2, 200],
        none: [0, 0, 400],
        not_uuid: [0, 0, 400],
        not_held: [0, 1, 403],
      },
      session: {
        valid: [2, 0, 200],
        none: [2, 0, 200],
        not_uuid: [2, 0, 200],
        not_held: [2, 0, 200],
      },
      unknown: {
        valid: [1, 0, 401],
        none: [1, 0, 401],
        not_uuid: [1, 0, 401],
        not_held: [1, 0, 401],
      },
    } as const;
    const seen: Record<string, Record<string, readonly number[]>> = {};
    for (const credential of Object.keys(credentials) as Array<
      keyof typeof credentials
    >) {
      seen[credential] = {};
      for (const state of ["valid", "none", "not_uuid", "not_held"] as const) {
        const { send, authenticator, table, lease, trace } = lane();
        const other = newLease();
        table.add(other);
        const headers = {
          valid: leaseHeaders(lease),
          none: {},
          not_uuid: leaseHeaders({
            turnId: "not-a-uuid",
            runtimeId: "not-a-uuid",
            leaseId: "not-a-uuid",
          }),
          not_held: leaseHeaders({ ...other, runtimeId: lease.runtimeId }),
        }[state];
        const response = await send(
          batch({ traceId: trace }),
          headers,
          credentials[credential],
        );
        (seen[credential] as Record<string, readonly number[]>)[state] = [
          authenticator.calls,
          table.reads,
          response.status,
        ];
      }
    }
    expect(seen).toEqual(expected);
  });

  test("S4 a lane's identity keys never cross to the other lane's spans", async () => {
    const { send, sink, flush, trace } = lane();
    const sessionKeys: [string, string][] = [
      ["werft.session_id", randomUUID()],
      ["session.id", randomUUID()],
      ["werft.attempt_id", "att_forged"],
      ["werft.execution_id", "exe_forged"],
    ];
    const turnKeys: [string, string][] = [
      ["werft.conversation_turn_id", randomUUID()],
      ["werft.conversation_runtime_id", randomUUID()],
    ];
    const everywhere = (attributes: [string, string][], traceId?: string) => ({
      ...(traceId === undefined ? {} : { traceId }),
      attributes,
      eventAttributes: attributes,
      linkAttributes: attributes,
      resource: attributes,
    });
    await send(batch(everywhere(sessionKeys, trace)));
    await send(batch(everywhere(turnKeys)), undefined, "tok");
    await flush();
    const keysOf = (span: (typeof sink.sent)[number] | undefined) =>
      span === undefined
        ? []
        : [
            ...Object.keys(span.attributes),
            ...Object.keys(span.resource),
            ...span.events.flatMap((event) => Object.keys(event.attributes)),
            ...span.links.flatMap((link) => Object.keys(link.attributes)),
          ];
    const [runtime, session] = sink.sent;
    expect(
      keysOf(runtime).filter((key) =>
        [
          "werft.session_id",
          "session.id",
          "werft.attempt_id",
          "werft.execution_id",
        ].includes(key),
      ),
    ).toEqual([]);
    expect(
      keysOf(session).filter((key) =>
        [
          "werft.conversation_turn_id",
          "werft.conversation_runtime_id",
        ].includes(key),
      ),
    ).toEqual([]);
    expect(runtime?.traceId).toBe(trace);
    expect(session?.traceId).toBe(TURN_TRACE);
  });

  test("an attempt id and a turn id that are the same UUID have per-minute bytes of their own", async () => {
    const now = 7_000_000;
    const lease = newLease();
    const table = new TurnTable();
    table.add(lease);
    const runtimeBody = batch({ traceId: traceOf(lease.turnId) });
    const sessionBody = batch({});
    expect(sessionBody.length).toBe(runtimeBody.length);
    const { handler } = setup({
      now: () => now,
      sizes: { maxBytesPerMinute: runtimeBody.length },
      attempts: { tok: attemptOf({ attemptId: lease.turnId }) },
      conversationRuntime: runtimeLaneOf(table),
    });
    const session = await handler(post(sessionBody));
    const runtime = await handler(
      post(runtimeBody, RUNTIME_BEARER, leaseHeaders(lease)),
    );
    expect([session.status, runtime.status]).toEqual([200, 200]);
  });

  test("the runtime's bearer on another path of the listener is 404 and reads no row", async () => {
    const { handler, table, lease } = lane();
    const response = await handler(
      new Request(
        "http://ingest.test/internal/conversation-runtime/next-turn",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${RUNTIME_BEARER}`,
            "content-type": "application/json",
            ...leaseHeaders(lease),
          },
          body: "{}",
        },
      ),
    );
    expect(response.status).toBe(404);
    expect(table.reads).toBe(0);
  });

  test("a refusal's log line names the turn in lower case and neither the runtime, the lease nor the bearer", async () => {
    const { send, records, lease, trace } = lane({
      state: "ended",
      lostForMs: 300_001,
    });
    const response = await send(
      batch({ traceId: trace }),
      leaseHeaders({ ...lease, turnId: lease.turnId.toUpperCase() }),
    );
    expect(response.status).toBe(409);
    expect(records.at(-1)?.turn_id).toBe(lease.turnId);
    const logged = JSON.stringify(records);
    for (const value of [
      lease.runtimeId,
      lease.leaseId,
      lease.runtimeId.toUpperCase(),
      lease.leaseId.toUpperCase(),
      RUNTIME_BEARER,
    ]) {
      expect(logged).not.toContain(value);
    }
  });

  test("a turn whose lease ran out is marked so; one that did not is not, whatever the runtime sends", async () => {
    const expired = lane({
      state: "ended",
      lostForMs: 1_000,
      leaseExpired: true,
    });
    await expired.send(batch({ traceId: expired.trace }));
    const reported = lane({ state: "ended", lostForMs: 1_000 });
    await reported.send(
      batch({
        traceId: reported.trace,
        attributes: [["werft.conversation_turn.lease_expired", true]],
      }),
    );
    await expired.flush();
    await reported.flush();
    const [marked] = expired.sink.sent;
    const [unmarked] = reported.sink.sent;
    expect(marked?.attributes["werft.conversation_turn.lease_expired"]).toBe(
      true,
    );
    expect("werft.fenced" in (marked?.attributes ?? {})).toBe(false);
    expect(
      "werft.conversation_turn.lease_expired" in (unmarked?.attributes ?? {}),
    ).toBe(false);
  });
});
