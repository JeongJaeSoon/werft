import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { assertProperty, fc } from "./property.ts";

const NAMES = [
  "PROPERTY_SEED",
  "PROPERTY_PATH",
  "PROPERTY_RUNS_MULTIPLIER",
  "PROPERTY_TIME_LIMIT_MS",
] as const;
const saved = new Map<string, string | undefined>();

// A shell that replays a failure has some of these set.
beforeEach(() => {
  for (const name of NAMES) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
});
afterEach(() => {
  for (const name of NAMES) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function count(options: { runs?: number; examples?: [number][] } = {}): number {
  let calls = 0;
  assertProperty(
    fc.property(fc.integer(), () => {
      calls += 1;
    }),
    options,
  );
  return calls;
}

describe("assertProperty with none of the daily job's variables set", () => {
  test("runs 200 values by default and the examples besides", () => {
    expect(count()).toBe(200);
    expect(count({ runs: 50 })).toBe(50);
    expect(count({ runs: 50, examples: [[1], [2], [3]] })).toBe(53);
  });
});

describe("a property split over tests", () => {
  const values = (split: { share?: { nth: number; of: number } } = {}) => {
    const seen: number[] = [];
    assertProperty(
      fc.property(fc.integer(), (value) => {
        seen.push(value);
      }),
      { runs: 11, examples: [[1], [2]], ...split },
    );
    return seen;
  };

  test("runs in all of them together what one test would have run", () => {
    for (const multiplier of ["", "20"]) {
      process.env.PROPERTY_RUNS_MULTIPLIER = multiplier;
      const parts = [1, 2, 3].map((nth) => values({ share: { nth, of: 3 } }));
      expect(parts.flat()).toEqual(values());
      expect(parts.every((part) => part.length > 0)).toBe(true);
    }
  });

  test("names a failure so that it is found again", () => {
    const failing = () =>
      assertProperty(
        fc.property(fc.integer({ min: 0, max: 1000 }), (n) => n < 700),
        { share: { nth: 2, of: 2 } },
      );
    let message = "";
    try {
      failing();
    } catch (error) {
      message = String(error);
    }
    const [, seed, path] = /seed: (-?\d+), path: "([^"]+)"/.exec(message) ?? [];
    expect(Number(path?.split(":")[0])).toBeGreaterThanOrEqual(100);
    process.env.PROPERTY_SEED = seed;
    process.env.PROPERTY_PATH = path;
    expect(failing).toThrow("Counterexample: [700]");
  });
});

describe("PROPERTY_RUNS_MULTIPLIER", () => {
  test("multiplies the generated runs, not the examples", () => {
    process.env.PROPERTY_RUNS_MULTIPLIER = "20";
    expect(count()).toBe(4000);
    expect(count({ runs: 50, examples: [[1], [2], [3]] })).toBe(1003);
  });

  test("an empty value is no value", () => {
    process.env.PROPERTY_RUNS_MULTIPLIER = "";
    expect(count()).toBe(200);
  });

  test("a value that is no positive integer is refused", () => {
    for (const value of ["0", "-1", "1.5", "20x", "10000"]) {
      process.env.PROPERTY_RUNS_MULTIPLIER = value;
      expect(() => count(), value).toThrow("PROPERTY_RUNS_MULTIPLIER");
    }
  });
});

describe("PROPERTY_TIME_LIMIT_MS", () => {
  test("stops generating values after the limit and still passes", async () => {
    process.env.PROPERTY_RUNS_MULTIPLIER = "1000";
    process.env.PROPERTY_TIME_LIMIT_MS = "100";
    let calls = 0;
    await assertProperty(
      fc.asyncProperty(fc.integer(), async () => {
        calls += 1;
        await Bun.sleep(5);
      }),
    );
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(1000);
  });

  test("a property may take its own limit, and says how many values ran", async () => {
    process.env.PROPERTY_TIME_LIMIT_MS = "1";
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await assertProperty(
        fc.asyncProperty(fc.integer(), () => Bun.sleep(1)),
        { runs: 5, dailyTimeLimitMs: 60_000 },
      );
      expect(log.mock.calls).toEqual([
        ["property: ran 5 of 5 values (time limit 60000 ms)"],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  test("a value that is no positive integer is refused", () => {
    for (const value of ["0", "-1", "1.5", "5s"]) {
      process.env.PROPERTY_TIME_LIMIT_MS = value;
      expect(() => count(), value).toThrow("PROPERTY_TIME_LIMIT_MS");
    }
  });
});

describe("a failure names its seed and path, which replay it", () => {
  test("PROPERTY_SEED and PROPERTY_PATH reach the same counterexample", () => {
    const failing = () =>
      assertProperty(
        fc.property(fc.integer({ min: 0, max: 1000 }), (n) => n < 700),
      );
    process.env.PROPERTY_SEED = "42";
    let message = "";
    try {
      failing();
    } catch (error) {
      message = String(error);
    }
    const path = /path: "([^"]+)"/.exec(message)?.[1];
    expect(path).toBeDefined();
    process.env.PROPERTY_PATH = path;
    expect(failing).toThrow("Counterexample: [700]");
  });
});
