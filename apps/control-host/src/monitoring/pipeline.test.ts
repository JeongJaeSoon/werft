import { afterEach, expect, jest, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { MonitoringSignal } from "@werft-ai/contracts";
import type { OpenMonitoringRecord } from "@werft-ai/db";
import {
  createLogger,
  processResource,
  traceQueries,
} from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import type { Family } from "../metrics/families.ts";
import { recordingLogger } from "../testing/listener-refusal.ts";
import { fakeReceivers, PRIVATE_ADDRESS } from "../testing/monitoring.ts";
import type { EnvironmentCollector } from "./delivery.ts";
import { environmentCollector } from "./environment.ts";
import { createMonitoringPipeline } from "./pipeline.ts";

const ENDPOINT = "http://collector.corp:4318";

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const connectionOf = (
  signals: MonitoringSignal[] = ["logs", "traces"],
  given: Partial<OpenMonitoringRecord> = {},
): OpenMonitoringRecord => ({
  target: { destination: "custom", endpoint: ENDPOINT },
  signals: signals.map((signal) => ({
    signal,
    lastSentAt: null,
    failure: null,
  })),
  includeContent: false,
  environmentUrl: null,
  hasCredential: false,
  credential: null,
  revision: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...given,
});

/** An api process whose stored connection is `state.connection`. */
function process(
  connection: OpenMonitoringRecord | null = connectionOf(),
  environment: EnvironmentCollector | null = null,
) {
  const net = fakeReceivers({ "collector.corp": [PRIVATE_ADDRESS] });
  const { logger: local, records: said } = recordingLogger();
  const state = {
    connection,
    outcomes: [] as { signal: string; reason: string | null }[],
    families: [] as Family[],
  };
  const pipeline = createMonitoringPipeline({
    local,
    resource: processResource({
      service: "werft-api",
      version: "1",
      instanceId: "i1",
    }),
    sharedResource: processResource({ service: "werft", version: "1" }),
  });
  closing.push(() => pipeline.close());
  return {
    net,
    said,
    state,
    pipeline,
    logger: createLogger({ sinks: [pipeline.logSink] }),
    tracer: createOtelTracer({
      serviceName: "werft-api",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: pipeline.spanExporter,
      exportOnEnd: true,
      wanted: () => pipeline.wants("traces"),
    }),
    start: () =>
      pipeline.start({
        store: {
          open: async () => state.connection,
          recordOutcome: async ({ signal, failure }) =>
            void state.outcomes.push({
              signal,
              reason: failure?.reason ?? null,
            }),
          claimMetricTurn: async () => null,
          keepTold: async () => false,
        },
        deliver: net.deliverFrom(environment),
        environment,
        sharedFamilies: async () => [],
        ownFamilies: () => state.families,
      }),
  };
}

const textOf = (body: Uint8Array) => new TextDecoder().decode(body);

test("what is said before the connection is read goes out with the rest", async () => {
  const { net, logger, pipeline, start } = process();
  logger.info("said at the start");
  await start();
  logger.info("said later");
  await pipeline.close();
  expect(net.received.map(({ url }) => url)).toEqual([`${ENDPOINT}/v1/logs`]);
  for (const line of ["said at the start", "said later", "werft-api"])
    expect(textOf(net.received[0]?.body ?? new Uint8Array())).toContain(line);
});

test("a receiver that never answers holds up no line, span or shutdown", async () => {
  const { net, logger, tracer, pipeline, start } = process();
  net.answer = () => new Promise(() => {});
  await start();
  const began = performance.now();
  const words = "x".repeat(10_000);
  // More than is held in memory.
  for (let at = 0; at < 2_000; at += 1) logger.info("line", { words });
  await tracer.withSpan(
    "werft.turn",
    { kind: "internal", parent: "root" },
    async () => {},
  );
  expect(performance.now() - began).toBeLessThan(2_000);
  const closed = performance.now();
  await pipeline.close();
  expect(performance.now() - closed).toBeLessThan(3_500);
});

test("[보안] what is said of a failed sending stays on stdout: it is never sent, and names no word of the receiver", async () => {
  const { net, said, state, logger, pipeline, start } = process();
  net.answer = () => new Response("the receiver's words", { status: 401 });
  await start();
  logger.info("one line");
  await pipeline.close();
  expect(state.outcomes).toEqual([
    { signal: "logs", reason: "credential_refused" },
  ]);
  expect(said).toMatchObject([
    {
      level: "warn",
      event: "monitoring.send_failed",
      fields: {
        signal: "logs",
        reason_code: "credential_refused",
        status: 401,
      },
    },
  ]);
  expect(net.received).toHaveLength(1);
  expect(textOf(net.received[0]?.body ?? new Uint8Array())).not.toContain(
    "monitoring.send_failed",
  );
  expect(JSON.stringify([said, state.outcomes])).not.toContain(
    "the receiver's words",
  );
});

test("a signal that is not connected is not held, and one switched off forgets what it held", async () => {
  const { net, state, logger, tracer, pipeline, start } = process(
    connectionOf(["traces"]),
  );
  await start();
  expect([
    pipeline.wants("logs"),
    pipeline.wants("metrics"),
    pipeline.wants("traces"),
  ]).toEqual([false, false, true]);
  logger.info("goes nowhere");
  await tracer.withSpan(
    "werft.turn",
    { kind: "internal", parent: "root" },
    async () => {},
  );
  state.connection = null;
  await pipeline.refresh();
  await pipeline.close();
  expect(net.received).toEqual([]);
});

test("the environment's collector is sent each workspace's spans apart, under its own header", async () => {
  const environment = environmentCollector({
    OTEL_TRACES_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT,
    TRACE_TENANT_HEADER: "X-Scope-OrgID: {workspace_id}",
    TRACE_INSTALL_TENANT: "install",
  });
  for (const endpoint of [ENDPOINT, `${ENDPOINT}/other`]) {
    const { net, tracer, pipeline, start } = process(
      connectionOf(["traces"], { target: { destination: "custom", endpoint } }),
      environment,
    );
    await start();
    for (const workspace of ["w1", "w2", "w1", undefined])
      await tracer.withSpan(
        "werft.turn",
        {
          kind: "internal",
          parent: "root",
          attributes:
            workspace === undefined ? {} : { "werft.workspace_id": workspace },
        },
        async () => {},
      );
    await pipeline.close();
    // Another address is one for all, with no such header.
    expect(net.received.map(({ headers }) => headers["x-scope-orgid"])).toEqual(
      endpoint === ENDPOINT ? ["w1", "w2", "install"] : [undefined],
    );
  }
});

const FROM_ENVIRONMENT = {
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT,
};

test.each([
  ["set in the console", null],
  ["carried from the environment", environmentCollector(FROM_ENVIRONMENT)],
])(
  "a connection %s is told how many statements ran, and each slow one alone",
  async (_, environment) => {
    const { net, tracer, pipeline, start } = process(
      connectionOf(["traces"], {
        environmentUrl: environment && `${ENDPOINT}/v1/traces`,
      }),
      environment,
    );
    const pool = traceQueries(new EventEmitter(), tracer, 50);
    const client = {
      query: (sql: string) => Bun.sleep(sql.includes("pg_sleep") ? 80 : 0),
    };
    pool.emit("connect", client);
    await start();
    await tracer.withSpan(
      "GET /v1/sessions",
      { kind: "server", parent: "root" },
      async () => {
        for (const sql of [
          "SELECT quick",
          "SELECT quick",
          "SELECT pg_sleep($1)",
        ])
          await client.query(sql);
      },
    );
    await pipeline.close();
    const sent = net.received.map(({ body }) => textOf(body)).join("");
    expect(sent).toContain("werft.db.query_count");
    expect(sent).toContain("SELECT pg_sleep($1)");
    expect(sent).not.toContain("SELECT quick");
  },
);

test("sending goes on by itself once a receiver that failed every signal answers again", async () => {
  jest.useFakeTimers();
  try {
    const { net, state, logger, tracer, start } = process(
      connectionOf(["logs", "metrics", "traces"]),
    );
    state.families = [
      {
        name: "sessions_open",
        type: "gauge",
        help: "",
        samples: [{ labels: {}, value: 1 }],
      },
    ];
    const later = async (seconds: number) => {
      for (let at = 0; at < seconds; at += 1) {
        if (at % 10 === 0) {
          logger.info("line");
          await tracer.withSpan(
            "werft.turn",
            { kind: "internal", parent: "root" },
            async () => {},
          );
        }
        jest.advanceTimersByTime(1_000);
        for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
      }
    };
    const last = () =>
      Object.fromEntries(
        state.outcomes.map(({ signal, reason }) => [signal, reason]),
      );
    net.answer = () => new Response(null, { status: 503 });
    await start();
    await later(180);
    expect(last()).toEqual({
      logs: "receiver_error",
      metrics: "receiver_error",
      traces: "receiver_error",
    });
    net.answer = () => new Response(null, { status: 200 });
    net.received.length = 0;
    await later(90);
    expect(last()).toEqual({ logs: null, metrics: null, traces: null });
    expect(new Set(net.received.map(({ url }) => url))).toEqual(
      new Set(
        ["logs", "metrics", "traces"].map((one) => `${ENDPOINT}/v1/${one}`),
      ),
    );
  } finally {
    jest.useRealTimers();
  }
});
