import { describe, expect, test } from "bun:test";
import type { MonitoringSignal } from "@werft-ai/contracts";
import type { IngestSpan, OtlpLog, OtlpMetric } from "@werft-ai/observability";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import {
  attemptOf,
  authenticatorOf,
  CountingDrops,
  leaseHeaders,
  newLease,
  RecordingSink,
  RUNTIME_BEARER,
  runtimeLaneOf,
  SESSION,
  TurnTable,
  turnsOf,
} from "../testing/ingest.ts";
import { recordingLogger } from "../testing/listener-refusal.ts";
import { ForwardQueue } from "./forward-queue.ts";
import { createIngestHandler } from "./listener.ts";

// What the pinned engine sends, one record of each signal, with what may not
// leave put where it puts it.
const SAID = "please refund the order of Kim";
const ONE_WORD = "refund";
const EMAIL = "someone@example.com";
const FORGED = "99999999-9999-4999-8999-999999999999";
const TRACE = "8ebf94dca67f1fccb6eda58d9194a42b";
const SPAN = "f24f28a7ea814a77";
const AT = "1700000000000000000";

const telemetry = installedDescriptors.find((one) => one.telemetry)?.telemetry;
if (!telemetry) throw new Error("no installed engine writes monitoring data");
const CONTENT = telemetry.contentAttributes;

const attributes = (given: Record<string, string | number>) =>
  Object.entries(given).map(([key, value]) => ({
    key,
    value:
      typeof value === "string"
        ? { stringValue: value }
        : { intValue: String(value) },
  }));
const WHOSE = {
  "werft.session_id": FORGED,
  "werft.agent_id": FORGED,
  "session.id": FORGED,
  "gen_ai.conversation.id": FORGED,
  "user.id": FORGED,
  "user.email": EMAIL,
  "organization.id": FORGED,
};
/** `body` with words where the engine puts the names of things. */
const misnamed = (body: unknown): unknown =>
  JSON.parse(
    JSON.stringify(body).replace(
      /claude_code\.[a-z_.]+|tool\.output|"tokens"/g,
      (name) => (name.startsWith('"') ? JSON.stringify(SAID) : SAID),
    ),
  );
const words = (value: string) =>
  attributes(Object.fromEntries(CONTENT.map((key) => [key, value])));

const under = (level: string, items: Record<string, unknown>) => [
  {
    resource: { attributes: attributes({ ...WHOSE, "host.name": EMAIL }) },
    [`scope${level}`]: [{ scope: { name: "engine" }, ...items }],
  },
];
const said = (value: string) => ({
  traces: {
    resourceSpans: under("Spans", {
      spans: [
        {
          traceId: TRACE,
          spanId: SPAN,
          name: "claude_code.tool",
          kind: 1,
          startTimeUnixNano: AT,
          endTimeUnixNano: AT,
          attributes: [
            ...attributes({ ...WHOSE, tool_name: "Bash", error: SAID }),
            ...words(value),
          ],
          events: [
            {
              name: "tool.output",
              timeUnixNano: AT,
              attributes: [...attributes(WHOSE), ...words(value)],
            },
          ],
          links: [
            {
              traceId: TRACE,
              spanId: SPAN,
              attributes: [...attributes(WHOSE), ...words(value)],
            },
          ],
          status: { code: 2, message: SAID },
        },
      ],
    }),
  },
  logs: {
    resourceLogs: under("Logs", {
      logRecords: [
        {
          timeUnixNano: AT,
          severityNumber: 9,
          severityText: SAID,
          body: { stringValue: "claude_code.user_prompt" },
          traceId: TRACE,
          spanId: SPAN,
          attributes: [
            ...attributes({ ...WHOSE, prompt_length: 30, unheard_of: SAID }),
            ...words(value),
          ],
        },
      ],
    }),
  },
  metrics: {
    resourceMetrics: under("Metrics", {
      metrics: [
        {
          name: "claude_code.token.usage",
          unit: "tokens",
          description: SAID,
          sum: {
            aggregationTemporality: 1,
            isMonotonic: true,
            dataPoints: [
              {
                attributes: [
                  ...attributes({ ...WHOSE, type: "input" }),
                  ...words(value),
                ],
                startTimeUnixNano: AT,
                timeUnixNano: AT,
                asDouble: 12,
              },
            ],
          },
        },
        { name: "of.another.kind", gauge: { dataPoints: [] } },
      ],
    }),
  },
});

function setup(
  options: { signals?: MonitoringSignal[]; content?: boolean } = {},
) {
  const state = {
    signals: options.signals ?? (["logs", "metrics", "traces"] as const),
    content: options.content ?? false,
  };
  const got = {
    spans: [] as IngestSpan[],
    logs: [] as OtlpLog[],
    metrics: [] as OtlpMetric[],
  };
  const server = new RecordingSink();
  const drops = new CountingDrops();
  const table = new TurnTable();
  const lease = newLease();
  const turn = table.add(lease);
  const lines: unknown[] = [];
  const handler = createIngestHandler({
    authenticator: authenticatorOf({
      tok: attemptOf(),
      lost: attemptOf({ fence: { state: "lost", lostAt: new Date(0) } }),
    }),
    turns: turnsOf([]),
    queue: new ForwardQueue(server, drops),
    lines: { wanted: () => true, write: (line) => void lines.push(line) },
    spansWanted: () => true,
    engine: {
      resource: { "service.name": "claude-code" },
      contentAttributes: new Set(CONTENT),
      wanted: (signal) => [...state.signals].includes(signal),
      includesContent: () => state.content,
      spans: (spans) => void got.spans.push(...spans),
      log: (log) => void got.logs.push(log),
      metric: (metric) => void got.metrics.push(metric),
    },
    ownProcesses: {
      serviceOf: async (token) => (token === "slack" ? "werft-slack" : null),
    },
    drops,
    sizes: async () => ({
      maxRequestBytes: 1024 * 1024,
      maxBytesPerMinute: 1024 * 1024,
    }),
    limits: { fencedGraceSec: 300, maxConcurrent: 8 },
    logger: recordingLogger().logger,
    conversationRuntime: runtimeLaneOf(table),
  });
  const send = async (
    signal: MonitoringSignal,
    body: unknown,
    token = "tok",
    headers: Record<string, string> = {},
  ) =>
    (
      await handler(
        new Request(`http://ingest.test/v1/engine/${signal}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            ...headers,
          },
          body: body instanceof ReadableStream ? body : JSON.stringify(body),
        }),
      )
    ).status;
  /** One of each, and what every one of them was answered. */
  const sendAll = async (value = SAID, ...by: [string?, HeadersOf?]) => {
    const statuses: number[] = [];
    for (const signal of ["logs", "metrics", "traces"] as const)
      statuses.push(await send(signal, said(value)[signal], ...by));
    return statuses;
  };
  return { state, got, server, lines, drops, turn, lease, send, sendAll };
}
type HeadersOf = Record<string, string>;

const idsOf = ({ got }: ReturnType<typeof setup>) => [
  got.spans[0]?.attributes,
  got.logs[0]?.attributes,
  got.metrics[0]?.points[0]?.attributes,
];

describe("whose it is", () => {
  test("[보안] a session's records carry its own ids, whatever ids they came with", async () => {
    const at = setup({ content: true });
    expect(await at.sendAll()).toEqual([200, 200, 200]);
    const { workspaceId, agentId } = attemptOf();
    for (const given of idsOf(at))
      expect(given).toMatchObject({
        "werft.session_id": SESSION,
        "session.id": SESSION,
        "gen_ai.conversation.id": SESSION,
        "werft.workspace_id": workspaceId,
        "werft.agent_id": agentId,
      });
    expect(JSON.stringify(at.got)).not.toContain(FORGED);
    expect(at.got.spans[0]?.resource).toEqual({
      "service.name": "claude-code",
    });
  });

  test("[보안] a conversation's carry its own, under the lease of a turn of it", async () => {
    const at = setup({ content: true });
    const { conversationId, agentId, workspaceId } = at.turn;
    expect(
      await at.sendAll(SAID, RUNTIME_BEARER, leaseHeaders(at.lease)),
    ).toEqual([200, 200, 200]);
    for (const given of idsOf(at))
      expect(given).toMatchObject({
        "werft.conversation_id": conversationId,
        "session.id": conversationId,
        "gen_ai.conversation.id": conversationId,
        "werft.workspace_id": workspaceId,
        "werft.agent_id": agentId,
      });
    expect(JSON.stringify(at.got)).not.toContain(FORGED);
  });

  test("[보안] with no credential of a session or lease of a turn nothing is taken", async () => {
    const at = setup();
    const others = leaseHeaders(newLease());
    for (const [token, headers, status] of [
      ["unknown", {}, 401],
      ["lost", {}, 409],
      ["slack", {}, 403],
      [RUNTIME_BEARER, {}, 400],
      [RUNTIME_BEARER, others, 404],
    ] as const)
      expect([token, await at.sendAll(SAID, token, headers)]).toEqual([
        token,
        [status, status, status],
      ]);
    expect(at.got).toEqual({ spans: [], logs: [], metrics: [] });
  });

  test("[보안] a session cannot write into another's trace, and its logs stay with its spans", async () => {
    const at = setup();
    await at.sendAll();
    await at.sendAll(SAID, RUNTIME_BEARER, leaseHeaders(at.lease));
    const [mine, theirs] = at.got.spans.map(({ traceId }) => traceId);
    expect(mine).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set([mine, theirs, TRACE]).size).toBe(3);
    expect(
      at.got.spans.map(({ links }) => links.map(({ traceId }) => traceId)),
    ).toEqual([[mine as string], [theirs as string]]);
    expect(at.got.logs.map(({ traceId }) => traceId)).toEqual([
      mine as string,
      theirs as string,
    ]);
  });
});

describe("the words of a conversation, code and tools", () => {
  test("[보안] never go while they are switched off, whatever the engine sent", async () => {
    for (const value of [SAID, ONE_WORD]) {
      const at = setup();
      expect(await at.sendAll(value)).toEqual([200, 200, 200]);
      const sent = JSON.stringify(at.got);
      expect([value, sent.includes(value)]).toEqual([value, false]);
      expect(sent).not.toContain(SAID);
      // What describes the work goes on.
      expect(at.got.spans[0]).toMatchObject({
        name: "claude_code.tool",
        attributes: { tool_name: "Bash" },
        events: [{ name: "tool.output", attributes: {} }],
        status: { code: 2 },
      });
      expect(at.got.logs[0]).toMatchObject({
        body: "claude_code.user_prompt",
        attributes: { prompt_length: 30 },
      });
      expect(at.got.metrics[0]).toMatchObject({
        name: "claude_code.token.usage",
        kind: "sum",
        temporality: "delta",
        points: [{ value: 12, attributes: { type: "input" } }],
      });
      for (const signal of ["logs", "metrics", "traces"] as const)
        await at.send(signal, misnamed(said(value)[signal]));
      expect(at.got).toMatchObject({
        spans: [{}, { name: "engine.record" }],
        logs: [{}, { body: "engine.record" }],
        metrics: [{}, { name: "engine.record", unit: "" }],
      });
      expect(JSON.stringify(at.got)).not.toContain(SAID);
    }
  });

  test("go while they are switched on, but for an account's email and name", async () => {
    const at = setup({ content: true });
    await at.sendAll();
    for (const given of idsOf(at))
      for (const key of CONTENT) expect(given?.[key]).toBe(SAID);
    expect(at.got.spans[0]?.events[0]?.attributes).toMatchObject({
      output: SAID,
    });
    expect(JSON.stringify(at.got)).not.toContain(EMAIL);
  });

  test("[보안] switching them off holds for an engine that runs on", async () => {
    const at = setup({ content: true });
    await at.sendAll();
    at.got.logs.length = 0;
    at.state.content = false;
    await at.send("logs", said(SAID).logs);
    expect(at.got.logs).toHaveLength(1);
    expect(JSON.stringify(at.got.logs)).not.toContain(SAID);
  });
});

test("only the signals that are chosen go, and none to the server's own connection", async () => {
  const at = setup({ signals: ["logs"] });
  expect(await at.sendAll()).toEqual([200, 204, 204]);
  expect(at.got).toMatchObject({ spans: [], metrics: [] });
  expect(at.got.logs).toHaveLength(1);
  at.state.signals = [];
  expect(await at.sendAll()).toEqual([204, 204, 204]);
  expect(at.got.logs).toHaveLength(1);
  // Switched off while the body was on its way.
  at.state.signals = ["logs"];
  const late = new ReadableStream(
    {
      pull(body) {
        at.state.signals = [];
        body.enqueue(new TextEncoder().encode(JSON.stringify(said(SAID).logs)));
        body.close();
      },
    },
    { highWaterMark: 0 },
  );
  expect(await at.send("logs", late)).toBe(204);
  expect(at.got.logs).toHaveLength(1);
  await Bun.sleep(10);
  expect([at.server.sent, at.lines]).toEqual([[], []]);
});

test("a metric of a kind no engine counts by is counted as dropped, and a body that is none is 400", async () => {
  const at = setup();
  await at.send("metrics", said(SAID).metrics);
  expect(at.drops.counts).toEqual({ unread_metric: 1 });
  for (const signal of ["logs", "metrics", "traces"] as const)
    expect(await at.send(signal, [])).toBe(400);
});
