import { describe, expect, test } from "bun:test";
import type { MonitoringSignal } from "@werft-ai/contracts";
import type { IngestSpan, OtlpLog, OtlpMetric } from "@werft-ai/observability";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import type { EngineTelemetry } from "@werft-ai/runtime-core";
import type { CompanyRules } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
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
import type { EngineRecord } from "./ports.ts";

// What the pinned engine sends, one record of each signal, with what may not
// leave put where it puts it.
const SAID = "please refund the order of Kim";
const ONE_WORD = "refund";
const EMAIL = "someone@example.com";
const FORGED = "99999999-9999-4999-8999-999999999999";
const TRACE = "8ebf94dca67f1fccb6eda58d9194a42b";
const SPAN = "f24f28a7ea814a77";
const AT = "1700000000000000000";

const [telemetry] = installedDescriptors.flatMap(
  (one) => one.telemetry ?? [],
) as [EngineTelemetry];
const KNOWN = Object.keys(telemetry.attributes);
/** What the pinned engine sends only once it is told to send words. */
const CONTENT = [
  "bash_command",
  "classifier_category",
  "content",
  "diff",
  "file_path",
  "full_command",
  "hook_definitions",
  "hook_matcher",
  "new_context",
  "output",
  "prompt",
  "prompt_text",
  "response",
  "response.model_output",
  "server_name",
  "skill_name",
  "subagent_type",
  "system_prompt_preview",
  "system_reminders",
  "tool_input",
  "tool_parameters",
  "user_prompt",
  "user_system_prompt",
  "vcs.ref.head.name",
  "vcs.ref.head.revision",
  "workflow.name",
  "workspace.host_paths",
];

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
/**
 * `body` with `value` everywhere a sender can put a text: as the name of each
 * thing, under each known name, as a name itself, inside a list and in what
 * is said of a failure.
 */
const filledWith = (value: string, body: unknown): unknown =>
  JSON.parse(JSON.stringify(body), (key, held) => {
    if (key === "attributes")
      return [
        ...attributes(Object.fromEntries(KNOWN.map((name) => [name, value]))),
        { key: value, value: { intValue: "1" } },
        {
          key: "listed",
          value: { arrayValue: { values: [{ stringValue: value }] } },
        },
      ];
    // None of it goes, and a large one is refused.
    if (key === "resource") return {};
    if (["name", "unit", "severityText", "message"].includes(key)) return value;
    return key === "body" ? { stringValue: value } : held;
  });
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
            ...attributes({
              ...WHOSE,
              tool_name: "Bash",
              error: SAID,
              tool_use_id: "toolu_1",
            }),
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
            ...attributes({
              ...WHOSE,
              prompt_length: 30,
              model: "claude-sonnet-5-20260929",
              tool_use_id: "toolu_1",
              unheard_of: SAID,
            }),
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
    modelsRead: true,
    rules: null as CompanyRules | null,
  };
  const got = {
    spans: [] as IngestSpan[],
    logs: [] as OtlpLog[],
    metrics: [] as OtlpMetric[],
  };
  // The pipeline's to choose; both are looked at here.
  const asSent = <T>({ bare, worded }: EngineRecord<T>): T =>
    state.content ? worded() : bare;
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
      known: telemetry,
      models: async () => {
        if (!state.modelsRead) throw new Error("the database is away");
        return new Set(["claude-sonnet-5"]);
      },
      wanted: (signal) => [...state.signals].includes(signal),
      spans: (spans) => void got.spans.push(...spans.map(asSent)),
      log: (log) => void got.logs.push(asSent(log)),
      metric: (metric) => void got.metrics.push(asSent(metric)),
    },
    ownProcesses: {
      serviceOf: async (token) => (token === "slack" ? "werft-slack" : null),
    },
    drops,
    companyRules: async (workspaceId) =>
      workspaceId === attemptOf().workspaceId ? state.rules : null,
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
  /** A line of the worker's own log. */
  const sendLine = async (event: string) =>
    (
      await handler(
        new Request("http://ingest.test/v1/logs", {
          method: "POST",
          headers: {
            authorization: "Bearer tok",
            "content-type": "application/x-ndjson",
          },
          body: JSON.stringify({
            timestamp: "2026-12-28T00:00:00.000Z",
            level: "info",
            event,
            message: "said",
            ...LINE_IDS,
          }),
        }),
      )
    ).status;
  return {
    state,
    got,
    server,
    lines,
    drops,
    turn,
    lease,
    send,
    sendAll,
    sendLine,
  };
}
type HeadersOf = Record<string, string>;
const LINE_IDS = { trace_id: "a".repeat(32), span_id: "a".repeat(16) };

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

describe("the workspace's own masking rules", () => {
  const kim = companyRules({ name: "name", regex: /Kim/g });
  const failing: CompanyRules = {
    names: new Set(),
    find: () => Promise.reject(new Error("late")),
  };

  test("[보안] hide what they find in an engine's words, of every signal", async () => {
    const at = setup({ content: true });
    at.state.rules = kim;
    expect(await at.sendAll()).toEqual([200, 200, 200]);
    for (const [signal, sent] of Object.entries(at.got)) {
      const text = JSON.stringify(sent);
      expect([signal, text.includes("please refund the order of")]).toEqual([
        signal,
        true,
      ]);
      expect([signal, text.includes("Kim")]).toEqual([signal, false]);
    }
  });

  test("[보안] that could not check a record send it without its words", async () => {
    const at = setup();
    at.state.rules = failing;
    expect(await at.sendAll()).toEqual([200, 200, 200]);
    expect(at.got.spans).toHaveLength(1);
    at.state.content = true;
    // The pipeline sends the bare record where the words throw.
    expect(await at.sendAll()).toEqual([500, 500, 500]);
  });

  test("[보안] hide what they find in a worker's line, and one they could not check is dropped", async () => {
    const at = setup();
    // Wide enough to match the ids a line is told apart by.
    at.state.rules = companyRules({ name: "staff", regex: /staff-\d+|a{16}/g });
    expect(await at.sendLine("worker.staff-17")).toBe(204);
    expect(await at.sendLine("worker.ready")).toBe(204);
    expect(at.lines).toMatchObject([
      { level: "info", session_id: SESSION },
      { event: "worker.ready", session_id: SESSION, ...LINE_IDS },
    ]);
    expect(JSON.stringify(at.lines)).not.toContain("staff-17");
    at.state.rules = failing;
    expect(await at.sendLine("worker.ready")).toBe(204);
    expect(at.lines).toHaveLength(2);
    expect(at.drops.counts).toMatchObject({ unread_line: 1 });
  });
});

describe("the words of a conversation, code and tools", () => {
  test("[보안] without them only names and values known beforehand go, wherever a sender puts others", async () => {
    for (const value of [SAID, ONE_WORD]) {
      const at = setup();
      expect(await at.sendAll(value)).toEqual([200, 200, 200]);
      // What describes the work goes on.
      expect(at.got).toMatchObject({
        spans: [
          {
            name: "claude_code.tool",
            attributes: { tool_name: "Bash" },
            events: [{ name: "tool.output", attributes: {} }],
            status: { code: 2 },
          },
        ],
        logs: [
          {
            body: "claude_code.user_prompt",
            attributes: {
              prompt_length: 30,
              model: "claude-sonnet-5-20260929",
            },
          },
        ],
        metrics: [
          {
            name: "claude_code.token.usage",
            unit: "tokens",
            kind: "sum",
            temporality: "delta",
            points: [{ value: 12, attributes: { type: "input" } }],
          },
        ],
      });
      for (const signal of ["logs", "metrics", "traces"] as const)
        await at.send(signal, filledWith(value, said(value)[signal]));
      expect(at.got).toMatchObject({
        spans: [{}, { name: "engine.record", events: [{}] }],
        logs: [{}, { body: "engine.record", severity: { text: "" } }],
        metrics: [{}, { name: "engine.record", unit: "" }],
      });
      const sent = JSON.stringify(at.got);
      for (const words of [value, SAID])
        expect([words, sent.includes(words)]).toEqual([words, false]);
    }
  });

  test("while the registered models cannot be read the rest goes without a model's name", async () => {
    const at = setup();
    at.state.modelsRead = false;
    expect(await at.sendAll()).toEqual([200, 200, 200]);
    expect(at.got.logs[0]?.attributes).toMatchObject({ prompt_length: 30 });
    expect(at.got.logs[0]?.attributes).not.toHaveProperty("model");
  });

  test("an id is made anew, alike wherever it stands", async () => {
    const at = setup();
    await at.sendAll();
    const [span, log] = idsOf(at).map((given) => given?.tool_use_id);
    expect(span).toMatch(/^[0-9a-f]{32}$/);
    expect(log).toBe(span as string);
  });

  test("with them all goes but an account's email and name", async () => {
    const at = setup({ content: true });
    expect(await at.sendAll()).toEqual([200, 200, 200]);
    for (const given of idsOf(at))
      for (const key of CONTENT) expect(given?.[key]).toBe(SAID);
    expect(at.got.spans[0]?.events[0]?.attributes).toMatchObject({
      output: SAID,
    });
    expect(JSON.stringify(at.got)).not.toContain(EMAIL);
  });

  test.each([
    "anthropic-api-key",
    "github-pat",
    "json-web-token",
    "private-key",
    "slack-bot-token",
  ])(
    "[보안] with them a value shaped like a secret is masked, wherever it stands: %s",
    async (rule) => {
      const value = fakeSecret(rule);
      const at = setup({ content: true });
      for (const signal of ["logs", "metrics", "traces"] as const)
        expect(
          await at.send(
            signal,
            filledWith(`${SAID} ${value}`, said(SAID)[signal]),
          ),
        ).toBe(200);
      const escaped = JSON.stringify(value).slice(1, -1);
      for (const [signal, sent] of Object.entries(at.got)) {
        const text = JSON.stringify(sent);
        // The words around it stay. Told, not shown: a failure prints no value.
        expect([signal, text.includes(SAID)]).toEqual([signal, true]);
        expect([signal, text.includes(escaped)]).toEqual([signal, false]);
      }
    },
  );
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

test("a metric of a kind no engine counts by is counted as dropped, and a body that is none, or nested past reading, is 400", async () => {
  const at = setup();
  await at.send("metrics", said(SAID).metrics);
  expect(at.drops.counts).toEqual({ unread_metric: 1 });
  for (const signal of ["logs", "metrics", "traces"] as const)
    expect(await at.send(signal, [])).toBe(400);
  const deep = 200_000;
  const nested = `{"arrayValue":${"[".repeat(deep)}${"]".repeat(deep)}}`;
  for (const signal of ["logs", "metrics", "traces"] as const) {
    const body = JSON.stringify(filledWith("x", said("x")[signal])).replace(
      '{"intValue":"1"}',
      nested,
    );
    const { body: stream } = new Response(body);
    const answer = await setup().send(signal, stream);
    expect([signal, answer]).toEqual([signal, 400]);
  }
});
