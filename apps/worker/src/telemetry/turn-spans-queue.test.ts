import { describe, expect, test } from "bun:test";

import { createOtelTracer } from "@werft-ai/observability/otel";

import type { ContentPolicy } from "./content.ts";
import { SpanEmitter, type TurnStart } from "./turn-spans.ts";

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

/** Runs one turn that starts as `start` says and returns the spans it ended. */
async function turnSpans(start: TurnStart): Promise<Finished[]> {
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
    masker: { mask: (text) => text },
    scope: { sessionId: crypto.randomUUID(), attemptId: "attempt-1" },
  });
  emitter.beginTurn(start, FULL).end(ENDED);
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
