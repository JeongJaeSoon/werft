import { describe, expect, test } from "bun:test";
import { startFakeAnthropicServer } from "./fake-anthropic.ts";
import { latencyFrom } from "./fake-latency.ts";

// mulberry32: a fixed series, so the percentiles below are the same each run.
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("latencyFrom", () => {
  test("unset or empty is no delay", () => {
    expect(latencyFrom(undefined)).toBeUndefined();
    expect(latencyFrom("")).toBeUndefined();
    expect(latencyFrom("  ")).toBeUndefined();
  });

  test("fixed gives the same delay every time", () => {
    const next = latencyFrom("fixed:250");
    expect([next?.(), next?.(), next?.()]).toEqual([250, 250, 250]);
  });

  test("lognormal draws around the median and 90th percentile it was given", () => {
    const next = latencyFrom("lognormal:1000:3000", seeded(7));
    const draws = Array.from({ length: 4000 }, () => next?.() ?? -1).sort(
      (a, b) => a - b,
    );
    const p50 = draws[1999] ?? 0;
    const p90 = draws[3599] ?? 0;
    expect(p50).toBeGreaterThan(900);
    expect(p50).toBeLessThan(1100);
    expect(p90).toBeGreaterThan(2700);
    expect(p90).toBeLessThan(3300);
    expect(draws[0]).toBeGreaterThan(0);
  });

  test("anything else is refused, not read as no delay", () => {
    for (const spec of [
      "fixed",
      "fixed:-1",
      "fixed:abc",
      "lognormal:3000:1000",
      "lognormal:0:10",
      "lognormal:1000",
      "slow",
    ]) {
      expect(() => latencyFrom(spec)).toThrow("FAKE_MESSAGES_LATENCY must be");
    }
  });

  test("the fake server asks the function once per request", async () => {
    let asked = 0;
    const server = startFakeAnthropicServer(
      { text: "ok" },
      {
        latencyMs: () => {
          asked += 1;
          return 60;
        },
      },
    );
    try {
      for (let i = 0; i < 2; i += 1) {
        const started = performance.now();
        const response = await fetch(`${server.url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-5", messages: [] }),
        });
        expect(response.status).toBe(200);
        // Bun.sleep can wake up to 1 ms early by performance.now.
        expect(performance.now() - started).toBeGreaterThanOrEqual(59);
      }
      expect(asked).toBe(2);
    } finally {
      server.stop();
    }
  });
});
