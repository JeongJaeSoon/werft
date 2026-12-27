import { afterEach, describe, expect, jest, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { MonitoringSignal } from "@werft-ai/contracts";
import type { OpenMonitoringRecord } from "@werft-ai/db";
import {
  createLogger,
  processResource,
  traceQueries,
} from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { engineTo } from "../api/tracing-startup.ts";
import { engineRecords } from "../ingest/engine-records.ts";
import {
  decodeLogsRequest,
  decodeMetricsRequest,
  decodeTraceRequest,
} from "../ingest/otlp-json.ts";
import type { Family } from "../metrics/families.ts";
import { recordingLogger } from "../testing/listener-refusal.ts";
import { fakeReceivers, PRIVATE_ADDRESS } from "../testing/monitoring.ts";
import type { EnvironmentCollector } from "./delivery.ts";
import { environmentCollector } from "./environment.ts";
import {
  createMonitoringPipeline,
  type MonitoringPipeline,
} from "./pipeline.ts";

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
    /** The places whose words may leave; null while that cannot be read. */
    open: [] as string[] | null,
    /** What happens while that is being read. */
    meanwhile: async () => {},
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
        wordsOpenIn: async (places) => {
          await state.meanwhile();
          const { open } = state;
          if (open === null) throw new Error("the database is away");
          return new Set(
            places.map(({ id }) => id).filter((id) => open.includes(id)),
          );
        },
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

const WORDS = "refund the order of Kim";
const ATTRIBUTES = [
  { key: "prompt", value: { stringValue: WORDS } },
  { key: "duration_ms", value: { intValue: "12" } },
];
const NANOS = "1700000000000000000";

/** What an engine wrote in session `id`, one record of each signal. */
function handIn(pipeline: MonitoringPipeline, id: string) {
  const telemetry = installedDescriptors.find(
    (one) => one.telemetry,
  )?.telemetry;
  if (!telemetry) throw new Error("no installed engine writes any");
  const sink = engineTo({ pipeline, telemetry, models: async () => new Set() });
  const rewritten = engineRecords(sink, new Set(), {
    ids: { "werft.session_id": id },
    place: { kind: "session", id },
  });
  const under = (level: string, items: object) =>
    JSON.stringify({ [`resource${level}`]: [{ [`scope${level}`]: [items] }] });
  sink.spans(
    decodeTraceRequest(
      under("Spans", {
        spans: [
          {
            traceId: "8ebf94dca67f1fccb6eda58d9194a42b",
            spanId: "f24f28a7ea814a77",
            name: "claude_code.tool",
            startTimeUnixNano: NANOS,
            endTimeUnixNano: NANOS,
            attributes: ATTRIBUTES,
          },
        ],
      }),
    ).map(rewritten.span),
  );
  for (const log of decodeLogsRequest(
    under("Logs", {
      logRecords: [
        {
          timeUnixNano: NANOS,
          body: { stringValue: "claude_code.user_prompt" },
          attributes: ATTRIBUTES,
        },
      ],
    }),
  ))
    sink.log(rewritten.log(log));
  for (const metric of decodeMetricsRequest(
    under("Metrics", {
      metrics: [
        {
          name: "claude_code.token.usage",
          sum: {
            aggregationTemporality: 1,
            isMonotonic: true,
            dataPoints: [
              {
                attributes: ATTRIBUTES,
                startTimeUnixNano: NANOS,
                timeUnixNano: NANOS,
                asInt: "3",
              },
            ],
          },
        },
      ],
    }),
  ).metrics)
    sink.metric(rewritten.metric(metric));
}

describe("an engine's words", () => {
  const SIGNALS: MonitoringSignal[] = ["logs", "metrics", "traces"];
  const wanting = (given: Partial<OpenMonitoringRecord> = {}) =>
    connectionOf(SIGNALS, { includeContent: true, ...given });
  const elsewhere = {
    destination: "custom",
    endpoint: `${ENDPOINT}/second`,
  } as const;
  /** Each request, where it went and whether the words were in it. */
  const sentBy = ({ net }: ReturnType<typeof process>) =>
    net.received
      .map(({ url, body }) => {
        const text = textOf(body);
        // The figures go whatever becomes of the words.
        expect([url, text.includes("duration_ms")]).toEqual([url, true]);
        return `${url.slice(ENDPOINT.length)} ${text.includes(WORDS)}`;
      })
      .sort();
  const all = (words: boolean, at = "") =>
    SIGNALS.map((signal) => `${at}/v1/${signal} ${words}`);

  type Scene = Partial<{
    /** As they are handed in, unless they come before it is read. */
    connection: OpenMonitoringRecord;
    unread: boolean;
    /** What is changed while they wait. */
    change: (state: ReturnType<typeof process>["state"]) => void;
  }>;
  const scenes: [string, Scene, string[]][] = [
    ["go to the connection that asks for them", {}, all(true)],
    [
      "stay while it does not",
      { connection: connectionOf(SIGNALS) },
      all(false),
    ],
    ["stay where they came before it was read", { unread: true }, all(false)],
    [
      "stay once it asks no more",
      {
        change: (state) => {
          state.connection = connectionOf(SIGNALS, { revision: 2 });
        },
      },
      all(false),
    ],
    [
      "do not go to another that asks for them too",
      {
        change: (state) => {
          state.connection = wanting({ revision: 2, target: elsewhere });
        },
      },
      all(false, "/second"),
    ],
    [
      "stay once their place is closed",
      {
        change: (state) => {
          state.open = [];
        },
      },
      all(false),
    ],
    [
      "stay while their place cannot be read",
      {
        change: (state) => {
          state.open = null;
        },
      },
      all(false),
    ],
  ];
  test.each(scenes)("[보안] %s", async (_, scene, expected) => {
    const at = process(scene.connection ?? wanting());
    at.state.open = ["s1"];
    if (!scene.unread) await at.start();
    handIn(at.pipeline, "s1");
    if (scene.unread) await at.start();
    scene.change?.(at.state);
    await at.pipeline.refresh();
    await at.pipeline.close();
    expect(sentBy(at)).toEqual(expected);
  });

  test("[보안] left out because their place could not be read are told of on stdout, once and without them", async () => {
    const at = process(wanting());
    at.state.open = null;
    await at.start();
    handIn(at.pipeline, "s1");
    await at.pipeline.close();
    expect(sentBy(at)).toEqual(all(false));
    expect(at.said).toMatchObject([
      {
        level: "warn",
        event: "monitoring.words_left_out",
        fields: { source: "werft" },
      },
    ]);
    expect(JSON.stringify(at.said)).not.toContain(WORDS);
  });

  test("[보안] of one place that is closed stay, and those of another go with them", async () => {
    const at = process(wanting({ signals: connectionOf(["logs"]).signals }));
    at.state.open = ["s2"];
    await at.start();
    for (const id of ["s1", "s2"]) handIn(at.pipeline, id);
    await at.pipeline.close();
    const [sent] = at.net.received.map(({ body }) => textOf(body));
    expect(at.net.received).toHaveLength(1);
    expect(sent?.split(WORDS)).toHaveLength(2);
    expect(sent?.split("duration_ms")).toHaveLength(3);
  });

  test("[보안] stay where the connection stops asking while their place is read", async () => {
    const at = process(wanting());
    at.state.open = ["s1"];
    await at.start();
    handIn(at.pipeline, "s1");
    at.state.meanwhile = async () => {
      at.state.connection = connectionOf(SIGNALS, { revision: 2 });
      await at.pipeline.refresh();
    };
    await at.pipeline.close();
    expect(sentBy(at)).toEqual(all(false));
  });

  test("[보안] stay where they cannot be masked, or were handed in with nothing to send in their place", async () => {
    const at = process(wanting({ signals: connectionOf(["logs"]).signals }));
    at.state.open = ["s1"];
    await at.start();
    const line = (body: string) => ({
      resource: {},
      atMs: 1,
      severity: { number: 9, text: "info" },
      body,
      attributes: { duration_ms: 1 },
    });
    at.pipeline.log({
      place: { kind: "session", id: "s1" },
      bare: line("claude_code.user_prompt"),
      worded: () => {
        throw new Error("no masking today");
      },
    });
    at.pipeline.log(line(WORDS));
    at.state.connection = connectionOf(["logs"], { revision: 2 });
    await at.pipeline.refresh();
    await at.pipeline.close();
    expect(sentBy(at)).toEqual(["/v1/logs false"]);
  });

  test("[보안] a batch that is tried again is judged again", async () => {
    jest.useFakeTimers();
    try {
      const at = process(wanting({ signals: connectionOf(["logs"]).signals }));
      at.state.open = ["s1"];
      at.net.answer = () => new Response(null, { status: 503 });
      await at.start();
      handIn(at.pipeline, "s1");
      for (let second = 0; second < 15; second += 1) {
        jest.advanceTimersByTime(1_000);
        for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
        if (at.net.received.length > 0) at.state.open = [];
      }
      expect(sentBy(at)).toEqual(["/v1/logs false", "/v1/logs true"]);
    } finally {
      jest.useRealTimers();
    }
  });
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
