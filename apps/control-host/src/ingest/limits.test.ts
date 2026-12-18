import { describe, expect, test } from "bun:test";
import { batch, CountingDrops } from "../testing/ingest.ts";
import { ForwardQueue } from "./forward-queue.ts";
import { AttemptRateLimiter, TraceByteBudget } from "./limits.ts";
import { decodeTraceRequest } from "./otlp-json.ts";

describe("decoder bounds on repeated parts", () => {
  test("a huge scope name is cut, not carried on every span", () => {
    const body = JSON.parse(batch({}));
    body.resourceSpans[0].scopeSpans[0].scope.name = "s".repeat(1024 * 1024);
    const [span] = decodeTraceRequest(JSON.stringify(body));
    expect(span?.scope.name).toHaveLength(128);
  });

  test("the resource limit is in UTF-8 bytes", () => {
    const body = batch({ resource: [["service.name", "한".repeat(3000)]] });
    expect(() => decodeTraceRequest(body)).toThrow("too large");
  });
});

describe("TraceByteBudget", () => {
  test("a trace that used its budget stays over it after an idle hour", () => {
    let now = 0;
    const budget = new TraceByteBudget({ now: () => now });
    expect(budget.charge("t", 1500, 1000).overBudget).toBe(false);
    expect(budget.charge("t", 1, 1000).overBudget).toBe(true);
    now += 2 * 60 * 60_000;
    expect(budget.charge("t", 1, 1000).overBudget).toBe(true);
  });

  test("another trace is unaffected", () => {
    const budget = new TraceByteBudget({ now: () => 0 });
    budget.charge("a", 5000, 1000);
    expect(budget.charge("b", 10, 1000).overBudget).toBe(false);
  });

  test("the setting at each charge decides, at its exact byte", () => {
    const budget = new TraceByteBudget({ now: () => 0 });
    expect(budget.charge("t", 999, 1000).overBudget).toBe(false);
    expect(budget.charge("t", 0, 1000).overBudget).toBe(false);
    // Raised before the trace reached it: the trace goes on.
    expect(budget.charge("t", 1, 2000).overBudget).toBe(false);
    // Lowered to what it holds: the next charge is over.
    expect(budget.charge("t", 0, 1000).overBudget).toBe(true);
  });
});

describe("AttemptRateLimiter", () => {
  test("takes the setting's bytes in a minute to the byte, then answers how long until the minute ends", () => {
    let now = 0;
    const rate = new AttemptRateLimiter({ now: () => now });
    expect(rate.admit("a", 600, 1000)).toBeUndefined();
    expect(rate.admit("a", 400, 1000)).toBeUndefined();
    expect(rate.admit("a", 1, 1000)).toEqual({ retryAfterSec: 60 });
    now = 59_500;
    expect(rate.admit("a", 1, 1000)).toEqual({ retryAfterSec: 1 });
    now = 60_000;
    expect(rate.admit("a", 1000, 1000)).toBeUndefined();
  });

  test("a setting changed within the minute applies to the next request", () => {
    const rate = new AttemptRateLimiter({ now: () => 0 });
    expect(rate.admit("a", 1000, 1000)).toBeUndefined();
    expect(rate.admit("a", 500, 1500)).toBeUndefined();
    expect(rate.admit("a", 1, 1500)).toEqual({ retryAfterSec: 60 });
    // Another attempt has its own minute.
    expect(rate.admit("b", 1500, 1500)).toBeUndefined();
  });
});

describe("ForwardQueue with a collector that never answers", () => {
  test("after several abandoned sends batches are dropped without waiting", async () => {
    const drops = new CountingDrops();
    const queue = new ForwardQueue(
      { send: () => new Promise<void>(() => {}) },
      drops,
      { maxQueuedSpans: 100, maxSpansPerSend: 1, sendTimeoutMs: 100 },
    );
    const spans = decodeTraceRequest(
      batch(...Array.from({ length: 8 }, () => ({}))),
    );
    const started = performance.now();
    queue.enqueue(spans);
    await queue.close(2000);
    // Four sends wait out their 100 ms; the other four are dropped at once.
    // Without the cap all eight wait: about 800 ms.
    expect(performance.now() - started).toBeLessThan(600);
    expect(drops.counts.send_failed).toBe(8);
  });
});
