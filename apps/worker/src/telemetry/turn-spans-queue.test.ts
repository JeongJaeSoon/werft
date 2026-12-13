import { describe, expect, test } from "bun:test";

import { createOtelTracer } from "@werft-ai/observability/otel";

import type { ContentMasker, ContentPolicy } from "./content.ts";
import { type Launch, SpanEmitter, type TurnStart } from "./turn-spans.ts";

const FULL: ContentPolicy = { mode: "full", maxBytes: 32768 };
const ENDED = { status: "completed", reason: null, usage: undefined } as const;

type Finished = {
  name: string;
  spanId: string;
  parentSpanId: string | undefined;
  attributes: Record<string, unknown>;
  startMs: number;
  endMs: number;
};

const ms = ([seconds, nanos]: [number, number]) =>
  seconds * 1000 + Math.round(nanos / 1e6);

/** Runs the turns in order after `launch` is noted; returns the spans ended. */
async function turnSpans(
  start: TurnStart | TurnStart[],
  launch?: Launch,
  content: { policy: ContentPolicy; masker: ContentMasker } = {
    policy: FULL,
    masker: { mask: (text) => text },
  },
): Promise<Finished[]> {
  const finished: Finished[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-worker",
    sampler: { kind: "always_on", ratio: 1 },
    headers: {},
    tenantHeaders: () => ({}),
    exporter: {
      export(spans, done) {
        for (const span of spans) {
          finished.push({
            name: span.name,
            spanId: span.spanContext().spanId,
            parentSpanId: span.parentSpanContext?.spanId,
            attributes: { ...span.attributes },
            startMs: ms(span.startTime),
            endMs: ms(span.endTime),
          });
        }
        done({ code: 0 });
      },
      shutdown: async () => {},
    },
  });
  const emitter = new SpanEmitter({
    tracer,
    masker: content.masker,
    scope: { sessionId: crypto.randomUUID(), attemptId: "attempt-1" },
  });
  if (launch !== undefined) emitter.noteLaunch(launch);
  for (const one of [start].flat()) {
    emitter.beginTurn(one, content.policy).end(ENDED);
  }
  await tracer.forceFlush();
  return finished;
}

const QUEUED_AT = Date.parse("2026-12-12T01:00:00.000Z");
const DELIVERED_AT = Date.parse("2026-12-12T01:02:00.000Z");
const names = (spans: Finished[]) => spans.map((span) => span.name).sort();

describe("werft.queue_wait", () => {
  test("is a child of the turn from when the input was queued to when it was handed out", async () => {
    const spans = await turnSpans({
      turnId: "3",
      message: "hi",
      queued: { at: QUEUED_AT, until: DELIVERED_AT },
    });

    const root = spans.find((span) => span.name === "werft.turn");
    const wait = spans.find((span) => span.name === "werft.queue_wait");
    expect(wait).toBeDefined();
    expect(wait?.parentSpanId).toBe(root?.spanId);
    expect(wait?.startMs).toBe(QUEUED_AT);
    expect(wait?.endMs).toBe(DELIVERED_AT);
    expect(wait?.attributes).toEqual({
      "werft.attempt_id": "attempt-1",
      "werft.turn_id": 3,
    });
  });

  // An older control host sends no queued_at, and a redelivery carries none:
  // the turn's spans are what they were, only the wait is missing.
  test("is not drawn for an input without a queued time, and nothing else changes", async () => {
    expect(names(await turnSpans({ turnId: "1", message: "hi" }))).toEqual([
      "werft.turn",
    ]);
    expect(
      names(
        await turnSpans({
          turnId: "1",
          message: "hi",
          queued: { at: QUEUED_AT, until: DELIVERED_AT },
        }),
      ),
    ).toEqual(["werft.queue_wait", "werft.turn"]);
  });

  test("is not drawn when the times run backwards or do not parse", async () => {
    for (const queued of [
      { at: DELIVERED_AT, until: QUEUED_AT },
      { at: Number.NaN, until: DELIVERED_AT },
      { at: QUEUED_AT, until: Number.NaN },
    ]) {
      const spans = await turnSpans({ turnId: "1", message: "hi", queued });
      expect(names(spans)).toEqual(["werft.turn"]);
    }
  });

  test("a zero wait is still drawn", async () => {
    const spans = await turnSpans({
      turnId: "1",
      message: "hi",
      queued: { at: QUEUED_AT, until: QUEUED_AT },
    });
    const wait = spans.find((span) => span.name === "werft.queue_wait");
    expect(wait?.startMs).toBe(QUEUED_AT);
    expect(wait?.endMs).toBe(QUEUED_AT);
  });
});

describe("werft.worker_launch", () => {
  const launch: Launch = {
    start: QUEUED_AT,
    end: DELIVERED_AT,
    executionId: "exec-1",
  };

  test("is a child of the first turn only, from the reservation to the claim", async () => {
    const spans = await turnSpans(
      [
        { turnId: "1", message: "one" },
        { turnId: "2", message: "two" },
      ],
      launch,
    );

    const launches = spans.filter(
      (span) => span.name === "werft.worker_launch",
    );
    const first = spans.find(
      (span) =>
        span.name === "werft.turn" && span.attributes["werft.turn_id"] === 1,
    );
    expect(launches).toHaveLength(1);
    expect(launches[0]?.parentSpanId).toBe(first?.spanId);
    expect(launches[0]?.startMs).toBe(QUEUED_AT);
    expect(launches[0]?.endMs).toBe(DELIVERED_AT);
    expect(launches[0]?.attributes).toEqual({
      "werft.attempt_id": "attempt-1",
      "werft.execution_id": "exec-1",
    });
  });

  // Times from the wire can still disagree or fail to parse: such a pair draws
  // nothing rather than a bar of negative length.
  test("is not drawn when the end comes before the start, or a time does not parse", async () => {
    for (const bad of [
      { ...launch, start: DELIVERED_AT, end: QUEUED_AT },
      { ...launch, start: Number.NaN },
    ]) {
      const spans = await turnSpans({ turnId: "1", message: "one" }, bad);
      expect(names(spans)).toEqual(["werft.turn"]);
    }
  });

  test("is not drawn without a launch, as with an older control host", async () => {
    expect(names(await turnSpans({ turnId: "1", message: "one" }))).toEqual([
      "werft.turn",
    ]);
  });
});

const rootOf = (spans: Finished[]) =>
  spans.find((span) => span.name === "werft.turn");

describe("werft.turn from when the input was sent", () => {
  test("starts when the input was queued and carries the wait in milliseconds", async () => {
    const spans = await turnSpans({
      turnId: "1",
      message: "hi",
      queued: { at: QUEUED_AT, until: DELIVERED_AT },
    });

    const root = rootOf(spans);
    const wait = spans.find((span) => span.name === "werft.queue_wait");
    expect(root?.startMs).toBe(QUEUED_AT);
    expect(root?.startMs).toBe(wait?.startMs);
    expect(root?.attributes["werft.turn.queue_wait_ms"]).toBe(
      DELIVERED_AT - QUEUED_AT,
    );
  });

  // An older control host and a redelivery send no queued time: nobody here
  // knows when the input was sent, so the bar is what it was.
  test("without a queued time the turn starts when the worker began it and has no wait attribute", async () => {
    const before = Date.now();
    const root = rootOf(await turnSpans({ turnId: "1", message: "hi" }));
    const after = Date.now();

    expect(root?.startMs).toBeGreaterThanOrEqual(before);
    expect(root?.startMs).toBeLessThanOrEqual(after);
    expect(root?.attributes).not.toHaveProperty("werft.turn.queue_wait_ms");
  });

  test("times that run backwards or do not parse leave the turn as it was", async () => {
    for (const queued of [
      { at: DELIVERED_AT, until: QUEUED_AT },
      { at: Number.NaN, until: DELIVERED_AT },
      { at: QUEUED_AT, until: Number.NaN },
    ]) {
      const before = Date.now();
      const root = rootOf(
        await turnSpans({ turnId: "1", message: "hi", queued }),
      );
      expect(root?.startMs).toBeGreaterThanOrEqual(before);
      expect(root?.attributes).not.toHaveProperty("werft.turn.queue_wait_ms");
    }
  });

  test("a queued time ahead of this host's clock does not start the turn in the future", async () => {
    const at = Date.now() + 60_000;
    const before = Date.now();
    const root = rootOf(
      await turnSpans({
        turnId: "1",
        message: "hi",
        queued: { at, until: at + 5_000 },
      }),
    );
    const after = Date.now();

    expect(root?.startMs).toBeGreaterThanOrEqual(before);
    expect(root?.startMs).toBeLessThanOrEqual(after);
    expect(root?.attributes["werft.turn.queue_wait_ms"]).toBe(5_000);
  });
});

describe("turn span attributes", () => {
  const secret = crypto.randomUUID();
  const message = `fix the login page, my token is ${secret}`;
  const start: TurnStart = {
    turnId: "1",
    message,
    queued: { at: QUEUED_AT, until: DELIVERED_AT },
  };
  const launch: Launch = {
    start: QUEUED_AT,
    end: DELIVERED_AT,
    executionId: "exec-1",
  };
  const values = (spans: Finished[]) =>
    spans.flatMap((span) => Object.values(span.attributes).map(String));

  test("carry no words of the input with content off, and the wait is a number", async () => {
    const spans = await turnSpans(start, launch, {
      policy: { mode: "metadata", maxBytes: 32768 },
      masker: { mask: (text) => text },
    });

    expect(names(spans)).toEqual([
      "werft.queue_wait",
      "werft.turn",
      "werft.worker_launch",
    ]);
    for (const value of values(spans)) {
      expect(value).not.toContain(secret);
      expect(value).not.toContain("login page");
    }
    expect(typeof rootOf(spans)?.attributes["werft.turn.queue_wait_ms"]).toBe(
      "number",
    );
  });

  test("carry no secret the masker hides with content on", async () => {
    const spans = await turnSpans(start, launch, {
      policy: FULL,
      masker: { mask: (text) => text.replaceAll(secret, "[REDACTED]") },
    });

    for (const value of values(spans)) expect(value).not.toContain(secret);
    expect(typeof rootOf(spans)?.attributes["werft.turn.queue_wait_ms"]).toBe(
      "number",
    );
  });
});
