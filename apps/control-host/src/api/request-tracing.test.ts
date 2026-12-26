import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from "@werft-ai/contracts";
import {
  formatTraceparent,
  MemoryLogSink,
  noopTracer,
  StructuredLogger,
  type Tracer,
  traceQueries,
  turnTraceId,
} from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import { type Context, Hono } from "hono";
import { fakeWebSessions } from "../testing/web-session.ts";
import { ApiHttpError, createApiApp } from "./app.ts";
import { RequestTracing } from "./request-tracing.ts";
import { bearerFor, testKeyStore } from "./test-support/bearer.ts";

type Exported = Parameters<
  NonNullable<Parameters<typeof createOtelTracer>[0]["exporter"]>["export"]
>[0][number];

// The real OTel adapter with an exporter that keeps what it is given, so the
// tests read the spans a collector would receive.
function recordingTracer() {
  const spans: Exported[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-api-test",
    sampler: { kind: "always_on", ratio: 1 },
    headers: {},
    tenantHeaders: () => ({}),
    exporter: {
      export(batch, done) {
        spans.push(...batch);
        done({ code: 0 });
      },
      shutdown: async () => {},
    },
  });
  return { tracer, spans };
}

// The error namespace is a closed set: free text next to these keys would
// leave the span outside log masking.
const ERROR_KEYS = [
  "werft.error.category",
  "werft.error.code",
  "werft.error.retryable",
];

function errorKeys(span: Exported | undefined): string[] {
  return Object.keys(span?.attributes ?? {})
    .filter((key) => key.startsWith("werft.error."))
    .sort();
}

const SESSION = "00000000-0000-4000-8000-000000000001";
const OWNER = { headers: { Authorization: bearerFor("owner-1") } };
const CLIENT = {
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  sampled: false,
};

function apiWith(tracer: ReturnType<typeof recordingTracer>["tracer"]) {
  const sink = new MemoryLogSink();
  const logger = new StructuredLogger({ sinks: [sink] });
  const app = createApiApp({
    keyStore: testKeyStore,
    logger,
    tracer,
    registerRoutes: (router) => {
      router.get("/sessions/:id/ping", (context) => context.json({ ok: true }));
    },
    readiness: async () => ({ ready: true }) as never,
  });
  return { app, sink };
}

describe("API request span", () => {
  test("names the span by route template and stamps its ids on the log line", async () => {
    const { tracer, spans } = recordingTracer();
    const { app, sink } = apiWith(tracer);

    const response = await app.request(`/v1/sessions/${SESSION}/ping`, OWNER);
    expect(response.status).toBe(200);
    await tracer.shutdown();

    expect(spans).toHaveLength(1);
    const [span] = spans as [Exported];
    expect(span.name).toBe("GET /v1/sessions/:id/ping");
    expect(span.name).not.toContain(SESSION);
    expect(span.attributes).toMatchObject({
      "http.request.method": "GET",
      "http.route": "/v1/sessions/:id/ping",
      "http.response.status_code": 200,
      "werft.request_id": response.headers.get("X-Request-Id"),
      "werft.session_id": SESSION,
    });

    const completed = sink.records.find(
      (record) => record.event === "api.request.completed",
    );
    expect(completed?.trace_id).toBe(span.spanContext().traceId);
    expect(completed?.span_id).toBe(span.spanContext().spanId);
  });

  test("records a client traceparent as a link, never as the parent", async () => {
    const { tracer, spans } = recordingTracer();
    const { app } = apiWith(tracer);

    // sampled=00: the client cannot switch the API span off.
    await app.request(`/v1/sessions/${SESSION}/ping`, {
      headers: { ...OWNER.headers, traceparent: formatTraceparent(CLIENT) },
    });
    await tracer.shutdown();

    expect(spans).toHaveLength(1);
    const [span] = spans as [Exported];
    expect(span.spanContext().traceId).not.toBe(CLIENT.traceId);
    expect(span.parentSpanContext).toBeUndefined();
    expect(
      span.links.map((link) => [link.context.traceId, link.context.spanId]),
    ).toEqual([[CLIENT.traceId, CLIENT.spanId]]);
  });

  test("ignores a malformed traceparent and skips probes", async () => {
    const { tracer, spans } = recordingTracer();
    const { app } = apiWith(tracer);

    await app.request(`/v1/sessions/${SESSION}/ping`, {
      headers: { ...OWNER.headers, traceparent: "not-a-traceparent" },
    });
    await app.request("/healthz");
    await tracer.shutdown();

    expect(spans).toHaveLength(1);
    expect(spans[0]?.links).toHaveLength(0);
  });

  test("marks a 5xx span failed and leaves a 4xx unmarked", async () => {
    const { tracer, spans } = recordingTracer();
    const app = createApiApp({
      keyStore: testKeyStore,
      tracer,
      registerRoutes: (router) => {
        router.get("/boom", (context) => context.text("x", 503));
        router.get("/missing", (context) => context.text("x", 404));
      },
    });

    await app.request("/v1/boom", OWNER);
    await app.request("/v1/missing", OWNER);
    await tracer.shutdown();

    const byName = new Map(spans.map((span) => [span.name, span]));
    expect(byName.get("GET /v1/boom")?.status.code).toBe(2);
    expect(byName.get("GET /v1/boom")?.attributes["error.type"]).toBe("503");
    expect(byName.get("GET /v1/missing")?.status.code).not.toBe(2);
    // A response the routes wrote themselves names no error code.
    for (const span of spans) {
      expect(Object.keys(span.attributes)).not.toContain("werft.error.code");
    }
  });

  test("an error answer's code, category and retryable are on the span, a 4xx without error status", async () => {
    const { tracer, spans } = recordingTracer();
    const app = createApiApp({
      keyStore: testKeyStore,
      tracer,
      registerRoutes: (router) => {
        router.get("/conflict", () => {
          throw new ApiHttpError(409, "REVISION_CONFLICT", "Revision moved");
        });
        // Not the table's default for the code: the span says what the
        // answer said.
        router.get("/down", () => {
          throw new ApiHttpError(
            503,
            "BACKEND_UNAVAILABLE",
            "Authorization unavailable",
            undefined,
            null,
            "egress_decided",
          );
        });
        router.get("/crash", () => {
          throw new Error("unexpected");
        });
      },
    });

    expect((await app.request("/v1/conflict", OWNER)).status).toBe(409);
    expect((await app.request("/v1/down", OWNER)).status).toBe(503);
    expect((await app.request("/v1/crash", OWNER)).status).toBe(500);
    await tracer.shutdown();

    const byName = new Map(spans.map((span) => [span.name, span]));
    const conflict = byName.get("GET /v1/conflict");
    expect(conflict?.attributes).toMatchObject({
      "http.response.status_code": 409,
      "werft.error.code": "REVISION_CONFLICT",
      "werft.error.category": "conflict",
      "werft.error.retryable": false,
    });
    expect(errorKeys(conflict)).toEqual(ERROR_KEYS);
    expect(conflict?.status.code).toBe(0);
    expect(Object.keys(conflict?.attributes ?? {})).not.toContain("error.type");

    const down = byName.get("GET /v1/down");
    expect(down?.attributes).toMatchObject({
      "error.type": "503",
      "werft.error.code": "BACKEND_UNAVAILABLE",
      "werft.error.category": "unavailable",
      "werft.error.retryable": false,
    });
    expect(errorKeys(down)).toEqual(ERROR_KEYS);
    expect(down?.status.code).toBe(2);

    const crash = byName.get("GET /v1/crash");
    expect(crash?.attributes).toMatchObject({
      "error.type": "500",
      "werft.error.code": "INTERNAL_ERROR",
      "werft.error.category": "internal",
      "werft.error.retryable": false,
    });
    expect(errorKeys(crash)).toEqual(ERROR_KEYS);
  });

  test("with tracing off the responses and log lines are unchanged", async () => {
    const sink = new MemoryLogSink();
    const app = createApiApp({
      keyStore: testKeyStore,
      logger: new StructuredLogger({ sinks: [sink] }),
      registerRoutes: (router) => {
        router.get("/ping", (context) => context.json({ ok: true }));
      },
    });

    const response = await app.request("/v1/ping", OWNER);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    for (const record of sink.records) {
      expect(record).not.toHaveProperty("trace_id");
      expect(record).not.toHaveProperty("span_id");
    }
  });
});

function isRequestSpan(span: Exported): boolean {
  return "http.request.method" in span.attributes;
}

// A pg-shaped client on a traced pool; `fail` makes every statement fail.
function tracedClient(tracer: Tracer, fail?: Error) {
  const pool = traceQueries(new EventEmitter(), tracer);
  const client = {
    query: async (_sql: unknown): Promise<{ rows: [] }> => {
      if (fail !== undefined) throw fail;
      return { rows: [] };
    },
  };
  pool.emit("connect", client);
  return client;
}

async function withConsole(run: (dist: string) => Promise<void>) {
  const dist = await mkdtemp(join(tmpdir(), "web-dist-"));
  try {
    await writeFile(join(dist, "index.html"), "<!doctype html>");
    await run(dist);
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
}

describe("the route template", () => {
  const AGENT = "00000000-0000-4000-8000-0000000000a9";
  const OVERSIZED = "x".repeat(2 * 1024 * 1024);
  const web = fakeWebSessions(crypto.randomUUID());
  const PERSON = {
    headers: {
      Cookie: web.cookieFor("member", { userId: crypto.randomUUID() }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    },
  };

  test.each([
    ["without", false],
    ["with", true],
  ])(
    "is on the log line and the span %s the console served",
    async (_, served) => {
      const run = async (webDistDir?: string) => {
        const { tracer, spans } = recordingTracer();
        const sink = new MemoryLogSink();
        const app = createApiApp({
          identity: web.identity,
          keyStore: web.keyStore,
          logger: new StructuredLogger({ sinks: [sink] }),
          tracer,
          ...(webDistDir === undefined ? {} : { webDistDir }),
          registerRoutes: (router) => {
            // A middleware on a route's own pattern, and one that refuses.
            router.use("/agents/:id", (_context, next) => next());
            router.use("/agents/:id/*", async (context, next) => {
              if (context.req.param("id") === AGENT) {
                throw new ApiHttpError(404, "NOT_FOUND", "Agent not found");
              }
              await next();
            });
            router.get("/agents/counts", (context) => context.json({}));
            router.get("/agents/:id", (context) => context.json({}));
            router.get("/agents/:id/admins", (context) => context.json({}));
            router.post("/sessions", (context) => context.json({}));
          },
        });
        const other = crypto.randomUUID();
        const query = "?note=typed-by-a-person";
        const asks: [string, string, RequestInit, number, string][] = [
          [
            "refused",
            `/agents/${AGENT}/admins`,
            PERSON,
            404,
            "/agents/:id/admins",
          ],
          ["refused itself", `/agents/${AGENT}`, PERSON, 404, "/agents/:id"],
          [
            "served",
            `/agents/${other}/admins`,
            PERSON,
            200,
            "/agents/:id/admins",
          ],
          ["served first", "/agents/counts", PERSON, 200, "/agents/counts"],
          ["401", `/agents/${other}/admins`, {}, 401, "/agents/:id/admins"],
          ["401, no `:id`", "/agents/counts", {}, 401, "/agents/counts"],
          [
            "413",
            "/sessions",
            { ...PERSON, method: "POST", body: OVERSIZED },
            413,
            "/sessions",
          ],
          ["no route", `/nothing/${other}`, PERSON, 404, "/*"],
          ["no route, 401", `/nothing/${other}`, {}, 401, "/*"],
          [
            "no agent route",
            `/agents/${other}/no`,
            PERSON,
            404,
            "/agents/:id/*",
          ],
          [
            "no such method",
            `/agents/${other}/admins`,
            { ...PERSON, method: "DELETE" },
            404,
            "/agents/:id/*",
          ],
        ];
        for (const [name, path, init, status] of asks) {
          const response = await app.request(`/v1${path}${query}`, init);
          expect(response.status, name).toBe(status);
        }
        await tracer.shutdown();

        const expected = asks.map(([name, , , , template]) => [
          name,
          `/v1${template}`,
        ]);
        const lines = sink.records.filter(
          ({ event }) => event === "api.request.completed",
        );
        expect(
          lines.map(({ fields }, i) => [asks[i]?.[0], fields?.route_template]),
        ).toEqual(expected);
        const servers = spans.filter(isRequestSpan);
        expect(
          servers.map(({ attributes }, i) => [
            asks[i]?.[0],
            attributes["http.route"],
          ]),
        ).toEqual(expected);
        expect(servers.map(({ name }) => name)).toEqual(
          asks.map(
            ([, , init, , template]) =>
              `${init.method ?? "GET"} /v1${template}`,
          ),
        );
        const written = JSON.stringify([
          lines,
          servers.map(({ name, attributes }) => [name, attributes]),
        ]);
        for (const sent of [AGENT, other, "typed-by-a-person", "nothing"]) {
          expect(written).not.toContain(sent);
        }
      };
      if (served) await withConsole(run);
      else await run();
    },
  );
});

describe("statements under a request span", () => {
  function sessionsApi(
    tracer: Tracer,
    client: ReturnType<typeof tracedClient>,
    webDistDir?: string,
  ) {
    const statements = async (context: Context) => {
      for (const sql of ["BEGIN", "SELECT 1", "COMMIT"]) {
        await client.query(sql).catch(() => undefined);
      }
      return context.json({ ok: true });
    };
    return createApiApp({
      keyStore: testKeyStore,
      tracer,
      ...(webDistDir === undefined ? {} : { webDistDir }),
      registerRoutes: (router) => {
        router.get("/sessions/:id", statements);
        router.get("/sessions/:id/ping", statements);
      },
    });
  }

  test.each([
    ["without", false],
    ["with", true],
  ])(
    "a listed route %s the console served sums its statements onto its span; another draws them",
    async (_, served) => {
      const run = async (dist?: string) => {
        const { tracer, spans } = recordingTracer();
        const app = sessionsApi(tracer, tracedClient(tracer), dist);
        const id = crypto.randomUUID();
        expect((await app.request(`/v1/sessions/${id}`, OWNER)).status).toBe(
          200,
        );
        expect(
          (await app.request(`/v1/sessions/${id}/ping`, OWNER)).status,
        ).toBe(200);
        await tracer.shutdown();

        const servers = spans.filter(isRequestSpan);
        const [listed, other] = servers;
        expect(listed?.attributes["werft.db.query_count"]).toBe(3);
        expect(listed?.attributes["werft.db.duration_ms"]).toBeNumber();
        expect(other?.attributes["werft.db.query_count"]).toBeUndefined();
        // BEGIN and COMMIT never draw one; the other route's SELECT does.
        const statements = spans.filter((span) => !isRequestSpan(span));
        expect(statements.map((span) => span.name)).toEqual(["SELECT"]);
        expect(statements[0]?.parentSpanContext?.spanId).toBe(
          other?.spanContext().spanId,
        );
        expect(servers.map((span) => span.name)).toEqual([
          "GET /v1/sessions/:id",
          "GET /v1/sessions/:id/ping",
        ]);
      };
      if (served) await withConsole(run);
      else await run();
    },
  );

  // The other listed routes: each one dropped from the list would draw a span
  // per statement again.
  test.each([
    [
      "GET",
      "/sessions/:id/pending-requests",
      "/v1/sessions/:id/pending-requests",
    ],
    ["POST", "/sessions", "/v1/sessions"],
  ] as const)(
    "the listed route %s %s sums its statements onto its span",
    async (method, registered, template) => {
      const { tracer, spans } = recordingTracer();
      const client = tracedClient(tracer);
      const app = createApiApp({
        keyStore: testKeyStore,
        tracer,
        registerRoutes: (router) => {
          const statements = async (context: Context) => {
            await client.query("SELECT 1");
            await client.query("SELECT 2");
            return context.json({ ok: true });
          };
          if (method === "GET") router.get(registered, statements);
          else router.post(registered, statements);
        },
      });
      const path = template.replace(":id", crypto.randomUUID());
      expect((await app.request(path, { ...OWNER, method })).status).toBe(200);
      await tracer.shutdown();

      const server = spans.find(isRequestSpan);
      expect(server?.name).toBe(`${method} ${template}`);
      expect(server?.attributes["werft.db.query_count"]).toBe(2);
      expect(spans.filter((span) => !isRequestSpan(span))).toHaveLength(0);
    },
  );

  test("a failed statement on a listed route draws its own span with the error status and error.type", async () => {
    const { tracer, spans } = recordingTracer();
    const failure = Object.assign(new Error("canceling statement"), {
      code: "57014",
    });
    const app = sessionsApi(tracer, tracedClient(tracer, failure));
    const id = crypto.randomUUID();
    await app.request(`/v1/sessions/${id}`, OWNER);
    await tracer.shutdown();

    const server = spans.find(isRequestSpan);
    expect(server?.attributes["werft.db.query_count"]).toBe(3);
    const failed = spans.filter((span) => !isRequestSpan(span));
    expect(failed.map((span) => span.name)).toEqual([
      "BEGIN",
      "SELECT",
      "COMMIT",
    ]);
    for (const span of failed) {
      expect(span.status.code).toBe(2);
      expect(span.attributes["error.type"]).toBe("57014");
      expect(span.parentSpanContext?.spanId).toBe(server?.spanContext().spanId);
    }
  });
});

describe("worker gateway call span", () => {
  function gatewayApp(tracing: RequestTracing) {
    const app = new Hono();
    app.post("/internal/worker/next-input", (context) =>
      tracing.traceGatewayCall(
        context,
        { session_id: SESSION, turn_id: "1" },
        async () => context.json({ ok: true }),
      ),
    );
    return app;
  }

  async function post(
    app: Hono,
    headers: Record<string, string>,
  ): Promise<void> {
    const response = await app.request("/internal/worker/next-input", {
      method: "POST",
      headers,
    });
    expect(response.status).toBe(200);
  }

  const turnContext = {
    traceId: turnTraceId(SESSION, 1),
    spanId: "00f067aa0ba902b7",
    sampled: true,
  };

  test("becomes a child span only for this turn's trace id", async () => {
    const { tracer, spans } = recordingTracer();
    const app = gatewayApp(new RequestTracing(tracer));

    await post(app, { traceparent: formatTraceparent(turnContext) });
    await tracer.shutdown();

    expect(spans).toHaveLength(1);
    const [span] = spans as [Exported];
    expect(span.name).toBe("POST /internal/worker/next-input");
    expect(span.spanContext().traceId).toBe(turnContext.traceId);
    expect(span.parentSpanContext?.spanId).toBe(turnContext.spanId);
    expect(span.attributes["http.response.status_code"]).toBe(200);
  });

  // The gateway routes throw ApiHttpError and let the app turn it into the
  // response, so the span sees an exception carrying the status.
  test.each([
    [409, false, "REVISION_CONFLICT", "conflict", false],
    [503, true, "BACKEND_UNAVAILABLE", "unavailable", true],
  ])(
    "a handler that throws status %d is error=%p, with its status and code recorded",
    async (status, isError, code, category, retryable) => {
      const { tracer, spans } = recordingTracer();
      const tracing = new RequestTracing(tracer);
      const app = new Hono();
      app.post("/internal/worker/next-input", (context) =>
        tracing.traceGatewayCall(
          context,
          { session_id: SESSION, turn_id: "1" },
          async () => {
            throw Object.assign(new Error("refused"), {
              status,
              code,
              retryable,
            });
          },
        ),
      );
      await app.request("/internal/worker/next-input", {
        method: "POST",
        headers: { traceparent: formatTraceparent(turnContext) },
      });
      await tracer.shutdown();

      const [span] = spans as [Exported];
      expect(span.attributes["http.response.status_code"]).toBe(status);
      expect(span.status.code === 2).toBe(isError);
      expect(span.attributes["error.type"]).toBe(
        isError ? String(status) : undefined,
      );
      expect(span.attributes).toMatchObject({
        "werft.error.code": code,
        "werft.error.category": category,
        "werft.error.retryable": retryable,
      });
      expect(errorKeys(span)).toEqual(ERROR_KEYS);
    },
  );

  test("a thrown code the error table does not have is not recorded", async () => {
    const { tracer, spans } = recordingTracer();
    const tracing = new RequestTracing(tracer);
    const app = new Hono();
    app.post("/internal/worker/next-input", (context) =>
      tracing.traceGatewayCall(
        context,
        { session_id: SESSION, turn_id: "1" },
        async () => {
          throw Object.assign(new Error("refused"), {
            status: 503,
            code: "ECONNRESET",
            retryable: true,
          });
        },
      ),
    );
    await app.request("/internal/worker/next-input", {
      method: "POST",
      headers: { traceparent: formatTraceparent(turnContext) },
    });
    await tracer.shutdown();

    const [span] = spans as [Exported];
    expect(span.attributes["error.type"]).toBe("503");
    expect(
      Object.keys(span.attributes).filter((key) =>
        key.startsWith("werft.error."),
      ),
    ).toEqual([]);
  });

  test("makes no span without a traceparent or for another trace id", async () => {
    const { tracer, spans } = recordingTracer();
    const app = gatewayApp(new RequestTracing(tracer));

    await post(app, {});
    await post(app, { traceparent: formatTraceparent(CLIENT) });
    // Another turn of the same session is another trace too.
    await post(app, {
      traceparent: formatTraceparent({
        ...turnContext,
        traceId: turnTraceId(SESSION, 2),
      }),
    });
    await tracer.shutdown();

    expect(spans).toHaveLength(0);
  });

  test("a listed worker route sums its statements onto its span; another draws them", async () => {
    const { tracer, spans } = recordingTracer();
    const tracing = new RequestTracing(tracer);
    const client = tracedClient(tracer);
    const app = new Hono();
    for (const path of ["finalize", "next-input"]) {
      app.post(`/internal/worker/${path}`, (context) =>
        tracing.traceGatewayCall(
          context,
          { session_id: SESSION, turn_id: "1" },
          async () => {
            await client.query("SELECT 1");
            await client.query("SELECT 2");
            return context.json({ ok: true });
          },
        ),
      );
    }
    for (const path of ["finalize", "next-input"]) {
      const response = await app.request(`/internal/worker/${path}`, {
        method: "POST",
        headers: { traceparent: formatTraceparent(turnContext) },
      });
      expect(response.status).toBe(200);
    }
    await tracer.shutdown();

    const finalize = spans.find(
      (span) => span.name === "POST /internal/worker/finalize",
    );
    const nextInput = spans.find(
      (span) => span.name === "POST /internal/worker/next-input",
    );
    expect(finalize?.attributes["werft.db.query_count"]).toBe(2);
    expect(nextInput?.attributes["werft.db.query_count"]).toBeUndefined();
    const statements = spans.filter((span) => !isRequestSpan(span));
    expect(statements.map((span) => span.name)).toEqual(["SELECT", "SELECT"]);
    for (const span of statements) {
      expect(span.parentSpanContext?.spanId).toBe(
        nextInput?.spanContext().spanId,
      );
    }
  });

  test("the listed worker route append-events sums its statements onto its span", async () => {
    const { tracer, spans } = recordingTracer();
    const tracing = new RequestTracing(tracer);
    const client = tracedClient(tracer);
    const app = new Hono();
    app.post("/internal/worker/append-events", (context) =>
      tracing.traceGatewayCall(
        context,
        { session_id: SESSION, turn_id: "1" },
        async () => {
          await client.query("SELECT 1");
          await client.query("SELECT 2");
          return context.json({ ok: true });
        },
      ),
    );
    const response = await app.request("/internal/worker/append-events", {
      method: "POST",
      headers: { traceparent: formatTraceparent(turnContext) },
    });
    expect(response.status).toBe(200);
    await tracer.shutdown();

    const server = spans.find(isRequestSpan);
    expect(server?.name).toBe("POST /internal/worker/append-events");
    expect(server?.attributes["werft.db.query_count"]).toBe(2);
    expect(spans.filter((span) => !isRequestSpan(span))).toHaveLength(0);
  });

  test("the default tracing creates nothing", async () => {
    const app = gatewayApp(new RequestTracing(noopTracer));
    await post(app, { traceparent: formatTraceparent(turnContext) });
  });
});
