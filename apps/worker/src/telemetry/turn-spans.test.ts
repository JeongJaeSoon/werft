import { afterAll, describe, expect, test } from "bun:test";

import { turnTraceId, WORKER_SPAN_ATTRIBUTES } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import type { RuntimeEvent } from "@werft-ai/runtime-core";

import { SecretScrubber } from "../secret-scrubber.ts";
import type { ContentMasker, ContentPolicy } from "./content.ts";
import { NO_TURN_SPANS, SpanEmitter, type TurnSpans } from "./turn-spans.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
const FULL: ContentPolicy = { mode: "full", maxBytes: 32768 };
const ENDED = { status: "completed", reason: null, usage: undefined } as const;

type Finished = {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | undefined;
  attributes: Record<string, unknown>;
  links: { traceId: string; spanId: string }[];
  status: number;
};

class IdentityMasker implements ContentMasker {
  mask(text: string): string {
    return text;
  }
}

// What the api leaves out of a worker's span, for a reason: what was said, and
// ids it stamps from the credential instead.
const LEFT_OUT: ReadonlySet<string> = new Set([
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "werft.attempt_id",
  "werft.truncated.gen_ai.input.messages",
]);

/** Every attribute the tests of this file drew. */
const drawn = new Set<string>();

afterAll(() => {
  expect(drawn.size).toBeGreaterThan(10);
  expect(
    [...drawn].filter(
      (name) => !WORKER_SPAN_ATTRIBUTES.has(name) && !LEFT_OUT.has(name),
    ),
    "drawn by the worker, but neither sent on (WORKER_SPAN_ATTRIBUTES) nor left out on purpose",
  ).toEqual([]);
});

function harness(masker: ContentMasker = new IdentityMasker()) {
  const finished: Finished[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-worker",
    sampler: { kind: "always_on", ratio: 1 },
    exporter: {
      export(spans, done) {
        for (const span of spans) {
          for (const name of Object.keys(span.attributes)) drawn.add(name);
          finished.push({
            name: span.name,
            traceId: span.spanContext().traceId,
            spanId: span.spanContext().spanId,
            parentSpanId: span.parentSpanContext?.spanId,
            attributes: { ...span.attributes },
            links: span.links.map((link) => ({
              traceId: link.context.traceId,
              spanId: link.context.spanId,
            })),
            status: span.status.code,
          });
        }
        done({ code: 0 });
      },
      shutdown: async () => {},
    },
  });
  const emitter = new SpanEmitter({
    tracer,
    masker,
    scope: { sessionId: SESSION, attemptId: "attempt-1" },
  });
  return { emitter, finished, tracer };
}

const publicEvent = (event: string, data: Record<string, unknown>) =>
  ({ type: "public", event: { event, data } }) as unknown as RuntimeEvent;

const approvalRequested = (localId: string, toolCallId: string) =>
  ({
    type: "approval.requested",
    request: {
      localId,
      toolCallId,
      tool: { name: "Bash", input: {} },
      inputHash: "h",
      askedAt: 0,
      kind: "permission",
      display: {},
    },
  }) as unknown as RuntimeEvent;

function playTurn(turn: TurnSpans, output = "done"): void {
  turn.onEvent(
    publicEvent("assistant", {
      text: "I will list files.",
      message: {
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 100,
        },
      },
    }),
  );
  turn.onEvent(
    publicEvent("tool_use", {
      tool_call: { id: "tool-1", name: "Bash", input: { command: "ls" } },
    }),
  );
  turn.onEvent({ type: "tool.called", toolCallId: "tool-1", tool: "Bash" });
  turn.onEvent(approvalRequested("local-1", "tool-1"));
  turn.decided({
    requestId: "req-1",
    localId: "local-1",
    toolCallId: "tool-1",
    kind: "permission",
    decision: "allow",
    answerSurface: "slack",
  });
  turn.onEvent(
    publicEvent("tool_result", {
      tool_result: { tool_call_id: "tool-1", is_error: false, text: output },
    }),
  );
  turn.onEvent(publicEvent("assistant", { text: "All listed." }));
  turn.end({ status: "completed", reason: null, usage: { output_tokens: 9 } });
}

const named = (finished: Finished[], name: string) =>
  finished.filter((span) => span.name === name);

function printTree(finished: Finished[]): string {
  const depth = (span: Finished): number =>
    span.parentSpanId === undefined
      ? 0
      : 1 +
        depth(finished.find((p) => p.spanId === span.parentSpanId) as Finished);
  return finished
    .map((span) => `${"  ".repeat(depth(span))}${span.name}`)
    .sort()
    .join("\n");
}

describe("a turn's span tree", () => {
  test("is werft.turn over llm_request, tool, permission_wait under the tool, and checkpoint", async () => {
    const { emitter, finished, tracer } = harness();
    const turn = emitter.beginTurn({ turnId: "1", message: "list" }, FULL);
    turn.onEvent(publicEvent("assistant", { text: "I will list files." }));
    turn.onEvent(
      publicEvent("tool_use", {
        tool_call: { id: "tool-1", name: "Bash", input: { command: "ls" } },
      }),
    );
    turn.onEvent({ type: "tool.called", toolCallId: "tool-1", tool: "Bash" });
    turn.onEvent(approvalRequested("local-1", "tool-1"));
    turn.decided({
      requestId: "req-1",
      localId: "local-1",
      toolCallId: "tool-1",
      kind: "permission",
      decision: "allow",
    });
    turn.onEvent(
      publicEvent("tool_result", {
        tool_result: { tool_call_id: "tool-1", is_error: false, text: "a b" },
      }),
    );
    const checkpointSpan = turn.beginCheckpoint();
    checkpointSpan.end();
    turn.end(ENDED);
    await tracer.forceFlush();

    const root = named(finished, "werft.turn")[0] as Finished;
    const llm = named(finished, "werft.llm_request")[0] as Finished;
    const tool = named(finished, "werft.tool")[0] as Finished;
    const wait = named(finished, "werft.permission_wait")[0] as Finished;
    const checkpoint = named(finished, "werft.checkpoint")[0] as Finished;
    console.log(`span tree:\n${printTree(finished)}`);

    expect(root.parentSpanId).toBeUndefined();
    expect(llm.parentSpanId).toBe(root.spanId);
    expect(tool.parentSpanId).toBe(root.spanId);
    expect(wait.parentSpanId).toBe(tool.spanId);
    expect(checkpoint.parentSpanId).toBe(root.spanId);
    expect(new Set(finished.map((span) => span.traceId)).size).toBe(1);
  });

  test("the trace id is the deterministic turn trace id", async () => {
    const { emitter, finished, tracer } = harness();
    emitter.beginTurn({ turnId: "1", message: "m" }, FULL).end(ENDED);
    await tracer.forceFlush();
    expect(finished[0]?.traceId).toBe("49195af5635b4ac7af24c52c73de7491");
    expect(finished[0]?.traceId).toBe(turnTraceId(SESSION, 1));
  });

  test("the next turn links to the previous one and to the queueing request", async () => {
    const { emitter, finished, tracer } = harness();
    emitter.beginTurn({ turnId: "1", message: "a" }, FULL).end(ENDED);
    const queued = `00-${"a".repeat(32)}-${"b".repeat(16)}-01`;
    emitter
      .beginTurn({ turnId: "2", message: "b", traceContext: queued }, FULL)
      .end(ENDED);
    await tracer.forceFlush();

    const [one, two] = named(finished, "werft.turn") as [Finished, Finished];
    expect(two.traceId).toBe(turnTraceId(SESSION, 2));
    expect(two.links).toEqual([
      { traceId: "a".repeat(32), spanId: "b".repeat(16) },
      { traceId: one.traceId, spanId: one.spanId },
    ]);
    expect(one.links).toEqual([]);
  });

  test("a turn id that is not a number traces nothing", async () => {
    const { emitter, finished, tracer } = harness();
    const turn = emitter.beginTurn({ turnId: "t-7", message: "m" }, FULL);
    expect(turn).toBe(NO_TURN_SPANS);
    expect(turn.traceparent()).toBeUndefined();
    await tracer.forceFlush();
    expect(finished).toEqual([]);
  });

  test("every span carries the attempt id", async () => {
    const { emitter, finished, tracer } = harness();
    playTurn(emitter.beginTurn({ turnId: "1", message: "list" }, FULL));
    await tracer.forceFlush();
    expect(finished.length).toBeGreaterThanOrEqual(4);
    for (const span of finished) {
      expect(span.attributes["werft.attempt_id"]).toBe("attempt-1");
    }
  });

  test("permission_wait carries the decision, the surface and the request id", async () => {
    const { emitter, finished, tracer } = harness();
    playTurn(emitter.beginTurn({ turnId: "1", message: "list" }, FULL));
    await tracer.forceFlush();
    const wait = named(finished, "werft.permission_wait")[0] as Finished;
    expect(wait.attributes).toMatchObject({
      "werft.permission_decision": "allow",
      "werft.answer_surface": "slack",
      "werft.pending_request_id": "req-1",
    });
  });

  test("tokens count cached input and the checkpoint revision rides on the root", async () => {
    const { emitter, finished, tracer } = harness();
    playTurn(
      emitter.beginTurn(
        { turnId: "1", message: "list", checkpointRevision: 4 },
        FULL,
      ),
    );
    await tracer.forceFlush();
    const llm = named(finished, "werft.llm_request")[0] as Finished;
    expect(llm.attributes).toMatchObject({
      "gen_ai.usage.input_tokens": 110,
      "gen_ai.usage.output_tokens": 5,
      "gen_ai.usage.cache_read.input_tokens": 100,
    });
    const root = named(finished, "werft.turn")[0] as Finished;
    expect(root.attributes["werft.checkpoint_revision"]).toBe(4);
  });

  test("a model call's span has its answer's number, masked as any of the model's text, and holds one answer", async () => {
    const { emitter, finished, tracer } = harness({
      mask: (text) => text.replace("msg_2", "masked"),
    });
    const turn = emitter.beginTurn({ turnId: "1", message: "m" }, FULL);
    const said = (id?: unknown, output = 1) =>
      turn.onEvent(
        publicEvent("assistant", {
          text: "hm",
          message: { id, usage: { output_tokens: output } },
        }),
      );
    said("msg_1", 1);
    said("msg_1", 2);
    // Two agents of the turn are answered at once.
    said("msg_2", 7);
    said(undefined, 3);
    said(42, 4);
    turn.end(ENDED);
    await tracer.forceFlush();
    expect(
      named(finished, "werft.llm_request").map(({ attributes }) => [
        attributes["gen_ai.response.id"],
        attributes["gen_ai.usage.output_tokens"],
      ]),
    ).toEqual([
      ["msg_1", 2],
      ["masked", 7],
      [undefined, 4],
    ]);
  });

  test("a subagent's tool hangs under the tool call that started it", async () => {
    const { emitter, finished, tracer } = harness();
    const turn = emitter.beginTurn({ turnId: "1", message: "m" }, FULL);
    turn.onEvent(
      publicEvent("tool_use", {
        tool_call: { id: "agent-1", name: "Task", input: {} },
      }),
    );
    turn.onEvent({ type: "tool.called", toolCallId: "agent-1", tool: "Task" });
    turn.onEvent(
      publicEvent("tool_use", {
        parent_tool_use_id: "agent-1",
        tool_call: { id: "inner-1", name: "Read", input: {} },
      }),
    );
    turn.onEvent({ type: "tool.called", toolCallId: "inner-1", tool: "Read" });
    turn.end(ENDED);
    await tracer.forceFlush();
    const tools = named(finished, "werft.tool");
    const outer = tools.find(
      (s) => s.attributes["gen_ai.tool.name"] === "Task",
    );
    const inner = tools.find(
      (s) => s.attributes["gen_ai.tool.name"] === "Read",
    );
    expect(inner?.parentSpanId).toBe(outer?.spanId);
  });

  test("a failed turn marks the root as an error", async () => {
    const { emitter, finished, tracer } = harness();
    emitter
      .beginTurn({ turnId: "1", message: "m" }, FULL)
      .end({ status: "failed", reason: "turn_timeout", usage: undefined });
    await tracer.forceFlush();
    expect((finished[0] as Finished).status).toBe(2);
  });

  test("a failed turn's root carries the code it was stored with, and one this build does not know is left out", async () => {
    const { emitter, finished, tracer } = harness();
    for (const [turnId, errorCode] of [
      ["1", "PROVIDER_BUSY"],
      ["2", "NEWER_CODE"],
    ] as const)
      emitter.beginTurn({ turnId, message: "m" }, FULL).end({
        status: "failed",
        reason: "api_error",
        errorCode,
        usage: undefined,
      });
    await tracer.forceFlush();
    const [known, newer] = named(finished, "werft.turn");
    expect(known?.attributes).toMatchObject({
      "error.type": "PROVIDER_BUSY",
      "werft.error.code": "PROVIDER_BUSY",
      "werft.error.category": "outside",
      "werft.error.retryable": true,
    });
    expect(Object.keys(newer?.attributes ?? {}).join()).not.toContain("error");
  });

  test("the first turn reports the engine start once", async () => {
    const { emitter, finished, tracer } = harness();
    emitter.noteEngineStart(Date.now() - 2000, Date.now() - 1000);
    for (const id of ["1", "2"]) {
      emitter.beginTurn({ turnId: id, message: "m" }, FULL).end(ENDED);
    }
    await tracer.forceFlush();
    expect(named(finished, "werft.engine_start")).toHaveLength(1);
  });
});

describe("content attributes", () => {
  const korean = "한국어 내용입니다".repeat(20);
  const CONTENT_KEY = /^gen_ai\.(input|output|tool\.call\.(arguments|result))/;

  test("a Korean value is cut at the UTF-8 byte limit and keeps its original size", async () => {
    const { emitter, finished, tracer } = harness();
    emitter
      .beginTurn(
        { turnId: "1", message: korean },
        { mode: "full", maxBytes: 100 },
      )
      .end(ENDED);
    await tracer.forceFlush();
    const attributes = (finished[0] as Finished).attributes;
    const value = attributes["gen_ai.input.messages"] as string;
    const original = new TextEncoder().encode(
      JSON.stringify([{ role: "user", content: korean }]),
    ).byteLength;
    expect(new TextEncoder().encode(value).byteLength).toBeLessThanOrEqual(100);
    expect(value).not.toContain("�");
    expect(attributes["werft.truncated.gen_ai.input.messages"]).toBe(original);
  });

  test("metadata mode puts no content on any span, and the next turn in full mode does", async () => {
    const { emitter, finished, tracer } = harness();
    playTurn(
      emitter.beginTurn(
        { turnId: "1", message: "plan" },
        { mode: "metadata", maxBytes: 32768 },
      ),
      "tool output",
    );
    playTurn(emitter.beginTurn({ turnId: "2", message: "again" }, FULL));
    await tracer.forceFlush();
    const keys = (turnId: number) =>
      finished
        .filter((s) => s.traceId === turnTraceId(SESSION, turnId))
        .flatMap((s) => Object.keys(s.attributes))
        .filter((key) => CONTENT_KEY.test(key));
    expect(keys(1)).toEqual([]);
    expect(keys(2)).toContain("gen_ai.input.messages");
    expect(keys(2)).toContain("gen_ai.tool.call.result");
    expect(keys(2)).toContain("gen_ai.output.messages");
  });

  test("a claim value in a tool result never reaches an attribute", async () => {
    const claimed = "attempt-bound-claim-value";
    const scrubber = new SecretScrubber([claimed]);
    const { emitter, finished, tracer } = harness({
      mask: (text) => scrubber.scrub(text),
    });
    playTurn(
      emitter.beginTurn({ turnId: "1", message: `use ${claimed}` }, FULL),
      `value is ${claimed} ok`,
    );
    await tracer.forceFlush();
    expect(JSON.stringify(finished)).not.toContain(claimed);
    const tool = named(finished, "werft.tool")[0] as Finished;
    expect(tool.attributes["gen_ai.tool.call.result"]).toBe(
      "value is [REDACTED] ok",
    );
  });

  test("a claim value in a tool name or call id never reaches an attribute, even in metadata mode", async () => {
    const claimed = "attempt-bound-claim-value";
    const scrubber = new SecretScrubber([claimed]);
    const { emitter, finished, tracer } = harness({
      mask: (text) => scrubber.scrub(text),
    });
    const turn = emitter.beginTurn(
      { turnId: "1", message: "hi" },
      { mode: "metadata", maxBytes: 100 },
    );
    turn.onEvent({
      type: "tool.called",
      toolCallId: `id-${claimed}`,
      tool: `tool-${claimed}`,
    });
    turn.onEvent(approvalRequested("local-1", `id-${claimed}`));
    turn.end(ENDED);
    await tracer.forceFlush();

    expect(finished.length).toBeGreaterThan(0);
    expect(JSON.stringify(finished)).not.toContain(claimed);
  });

  test("a throw inside telemetry never reaches the caller", async () => {
    const failing = {
      mask: () => {
        throw new Error("masker failed");
      },
    };
    const { emitter, tracer } = harness(failing);
    // The first masked write is the input message: no spans, and no throw.
    const inert = emitter.beginTurn({ turnId: "1", message: "hi" }, FULL);
    expect(() => {
      inert.onEvent({ type: "tool.called", toolCallId: "t", tool: "Bash" });
      inert.granted("local-1");
      inert.beginCheckpoint().end();
      inert.end(ENDED);
    }).not.toThrow();

    // A turn that did open, then meets a throwing masker mid-way.
    let calls = 0;
    const flaky = harness({
      mask: (text) => {
        calls += 1;
        if (calls > 1) throw new Error("masker failed later");
        return text;
      },
    });
    const turn = flaky.emitter.beginTurn({ turnId: "1", message: "hi" }, FULL);
    expect(() => {
      turn.onEvent({ type: "tool.called", toolCallId: "t", tool: "Bash" });
      turn.onEvent(approvalRequested("local-1", "t"));
      turn.decided({
        requestId: "r",
        localId: "local-1",
        toolCallId: "t",
        kind: "permission",
        decision: "allow",
      });
      turn.granted("local-1");
      turn.beginCheckpoint().fail("x");
      turn.end(ENDED);
    }).not.toThrow();
    await tracer.forceFlush();
    await flaky.tracer.forceFlush();
  });

  test("a grant resumed from an earlier answer marks the tool as approved", async () => {
    const { emitter, finished, tracer } = harness();
    const turn = emitter.beginTurn({ turnId: "1", message: "hi" }, FULL);
    turn.onEvent({ type: "tool.called", toolCallId: "tool-1", tool: "Bash" });
    turn.onEvent(approvalRequested("local-1", "tool-1"));
    turn.granted("local-1");
    turn.end(ENDED);
    await tracer.forceFlush();

    const tool = named(finished, "werft.tool")[0] as Finished;
    expect(tool.attributes).toMatchObject({
      "werft.tool.decision": "allow",
      "werft.tool.decision_basis": "approval",
    });
  });
});
