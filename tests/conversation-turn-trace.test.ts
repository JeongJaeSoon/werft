import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ClaimTelemetry,
  conversationRuntimeTurnSchema,
  type TraceContentMode,
} from "@werft-ai/contracts";
import {
  conversationTurnTraceId,
  formatTraceparent,
  SPAN_NAMES,
  type SpanContext,
} from "@werft-ai/observability";
import type {
  AgentRun,
  RuntimeEvent,
  RuntimeModule,
} from "@werft-ai/runtime-core";
import { ForwardQueue } from "../apps/control-host/src/ingest/forward-queue.ts";
import { createIngestHandler } from "../apps/control-host/src/ingest/listener.ts";
import {
  authenticatorOf,
  CountingDrops,
  newLease,
  RecordingSink,
  RUNTIME_TOKEN,
  TurnTable,
  turnsOf,
} from "../apps/control-host/src/testing/ingest.ts";
import { recordingLogger } from "../apps/control-host/src/testing/listener-refusal.ts";
import { TopicDirectories } from "../apps/worker/src/conversation/topic-directories.ts";
import { TopicSessions } from "../apps/worker/src/conversation/topic-sessions.ts";
import { createConversationTurnRunner } from "../apps/worker/src/conversation/turn-runner.ts";
import { createConversationTelemetry } from "../apps/worker/src/telemetry/conversation-turn.ts";
import { fakeConversationTools } from "../apps/worker/src/testing/fake-conversation-tools.ts";
import { fakePermitRelay } from "../apps/worker/src/testing/fake-permit-relay.ts";

/**
 * A conversation turn's spans from the worker's turn runner to what the
 * control host's ingest listener forwards, with the engine scripted and the
 * requests handled in process.
 */

const ANSWER = "the answer of the agent";

let root: string;
const opened: TopicSessions[] = [];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conversation-trace-")));
});
afterEach(async () => {
  for (const sessions of opened.splice(0)) await sessions.dropAll();
  await rm(root, { force: true, recursive: true });
});

const publicEvent = (event: string, data: Record<string, unknown>) =>
  ({ type: "public", event: { event, data } }) as unknown as RuntimeEvent;

/** A model call that asks for a tool, the tool, and the call that answers. */
function engineEvents(named: string): RuntimeEvent[] {
  const ended = {
    type: "turn.ended",
    turn: {
      isError: false,
      abortedByStop: false,
      budgetExceeded: false,
      engineResult: {},
      cost: { countRestarted: false, unknown: true },
      inputs: [],
    },
  } satisfies RuntimeEvent;
  return [
    publicEvent("tool_use", {
      type: "assistant",
      message: { id: "msg_1" },
      tool_call: { id: "toolu_1", input: { query: named } },
    }),
    { type: "tool.called", toolCallId: "toolu_1", tool: named },
    publicEvent("tool_result", {
      type: "tool_result",
      tool_use_id: "toolu_1",
      content: named,
    }),
    publicEvent("assistant", {
      type: "assistant",
      message: { id: "msg_2" },
      text: ANSWER,
    }),
    // A turn that ends with no decision is asked for one, and ends again.
    ended,
    ended,
  ];
}

function scripted(events: RuntimeEvent[]): RuntimeModule {
  const run = {
    ready: async () => {},
    send: () => {},
    async *events() {
      yield* events;
    },
    abort: () => {},
    finishInput: () => {},
    close: async () => {},
  } as unknown as AgentRun;
  return {
    descriptor: { kind: "scripted" },
    builtinTools: [],
    eventCodec: { withNeutralFields: (event: unknown) => event },
    createRuntime: () => ({ start: () => run }),
  } as unknown as RuntimeModule;
}

/** Runs one turn whose model names a tool with both of the turn's bearers. */
async function traced(contentMode: TraceContentMode | "off") {
  const runtimeBearer = `runtime-${crypto.randomUUID()}`;
  const providerBearer = `provider-${crypto.randomUUID()}`;
  const lease = newLease();
  const table = new TurnTable();
  const event: SpanContext = {
    traceId: randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    sampled: true,
  };
  const row = table.add(lease, { traceContext: formatTraceparent(event) });
  const telemetry: ClaimTelemetry =
    contentMode === "off"
      ? { enabled: false }
      : {
          enabled: true,
          ingest_url: "http://ingest.test",
          content_mode: contentMode,
          content_max_bytes: 4_096,
        };
  const turn = conversationRuntimeTurnSchema.parse({
    turn_id: lease.turnId,
    lease_id: lease.leaseId,
    lease_expires_at: new Date(Date.now() + 150_000).toISOString(),
    scope: {
      workspace_id: row.workspaceId,
      agent_id: row.agentId,
      conversation_id: row.conversationId,
      topic_id: crypto.randomUUID(),
    },
    model: "claude-sonnet-4-5",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "egress_token", token: providerBearer },
    },
    call: { max_tokens: 1_024 },
    input: { id: crypto.randomUUID(), text: "a question" },
    fresh_input: { id: crypto.randomUUID(), text: "a question" },
    telemetry,
  });

  const sink = new RecordingSink();
  const drops = new CountingDrops();
  const handler = createIngestHandler({
    authenticator: authenticatorOf({}),
    turns: turnsOf([]),
    queue: new ForwardQueue(sink, drops),
    lines: { wanted: () => false, write: () => {} },
    spansWanted: () => true,
    ownProcesses: { serviceOf: async () => null },
    drops,
    sizes: async () => ({
      maxRequestBytes: 4 * 1024 * 1024,
      maxBytesPerMinute: 32 * 1024 * 1024,
    }),
    limits: { fencedGraceSec: 300, maxConcurrent: 8 },
    logger: recordingLogger().logger,
    conversationRuntime: {
      runtimeTokenOf: async (bearer) =>
        bearer === runtimeBearer ? RUNTIME_TOKEN : null,
      turns: table,
    },
  });
  const posted: { body: string; status: number }[] = [];
  const spans = createConversationTelemetry({
    bearer: runtimeBearer,
    runtimeId: lease.runtimeId,
    requestTimeoutMs: 5_000,
    fetch: async (url, init) => {
      const response = await handler(new Request(url, init));
      posted.push({ body: String(init.body), status: response.status });
      return response;
    },
  });
  const relay = fakePermitRelay();
  const sessions = new TopicSessions(new TopicDirectories(root), relay);
  opened.push(sessions);
  const result = await createConversationTurnRunner({
    runtime: scripted(engineEvents(`read ${runtimeBearer} ${providerBearer}`)),
    sessions,
    relay,
    tools: fakeConversationTools(),
    telemetry: spans,
  }).run(turn, new AbortController().signal);
  await spans.settle(5_000);
  // The listener hands spans to its sink after it has answered.
  await Bun.sleep(10);
  return {
    lease,
    event,
    result,
    posted,
    forwarded: sink.sent,
    drops: drops.counts,
    bearers: [runtimeBearer, providerBearer],
  };
}

test("a turn's spans reach the listener under its lease and are forwarded as one trace", async () => {
  const { lease, event, result, posted, forwarded, drops } =
    await traced("metadata");
  expect(result).toMatchObject({ outcome: "completed", text: ANSWER });
  expect(posted.map(({ status }) => status)).not.toEqual([]);
  expect(new Set(posted.map(({ status }) => status))).toEqual(new Set([200]));
  expect(drops).toEqual({});
  expect(forwarded.map((span) => span.name).sort()).toEqual(
    [
      SPAN_NAMES.llmRequest,
      SPAN_NAMES.llmRequest,
      SPAN_NAMES.tool,
      SPAN_NAMES.turn,
    ].sort(),
  );
  expect(new Set(forwarded.map((span) => span.traceId))).toEqual(
    new Set([conversationTurnTraceId(lease.turnId)]),
  );
  const rootSpan = forwarded.find((span) => span.name === SPAN_NAMES.turn);
  for (const span of forwarded) {
    expect(span.attributes["werft.conversation_turn_id"]).toBe(lease.turnId);
    if (span !== rootSpan) expect(span.parentSpanId).toBe(rootSpan?.spanId);
    // The answer, and none of its parts, follows from the Slack event.
    expect(span.links).toEqual(
      span === rootSpan
        ? [{ traceId: event.traceId, spanId: event.spanId, attributes: {} }]
        : [],
    );
  }
});

test("with monitoring off a turn answers the same and sends nothing", async () => {
  const { result, posted, forwarded } = await traced("off");
  expect(result).toMatchObject({ outcome: "completed", text: ANSWER });
  expect(posted).toEqual([]);
  expect(forwarded).toEqual([]);
});

test("[보안] what was asked and answered goes no further than the listener, though the worker sends it", async () => {
  // A worker from before the setting was retired still sends content.
  const { posted, forwarded } = await traced("full");
  const words = ["a question", ANSWER, "read "];
  expect(posted.map(({ body }) => body).join("\n")).toContain("read ");
  expect(forwarded.length).toBeGreaterThan(0);
  for (const said of words)
    expect(JSON.stringify(forwarded)).not.toContain(said);
});

test.each(["metadata", "full"] as const)(
  "[보안] no bearer of the turn is in the spans the worker sends, in %s mode",
  async (contentMode) => {
    const { posted, bearers } = await traced(contentMode);
    const sent = posted.map(({ body }) => body).join("\n");
    // The tool the model named is in what was sent, so its name was looked at.
    expect(sent).toContain(SPAN_NAMES.tool);
    expect(sent).toContain("read ");
    for (const bearer of bearers) expect(sent).not.toContain(bearer);
  },
);
