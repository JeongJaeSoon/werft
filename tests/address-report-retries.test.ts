import { describe, expect, test } from "bun:test";
import * as role from "../apps/control-host/src/api/address-reports.ts";
import * as proxy from "../apps/egress-proxy/src/address-report.ts";

// The egress proxy's image carries no workspace package, so the two
// reporters keep the rule apiece: the waits here are both of theirs.
describe("the waits after an address report that did not land", () => {
  test("the egress proxy and the other reporting processes wait alike", () => {
    expect(proxy.RETRY_MS).toBe(role.RETRY_MS);
    expect([...proxy.FIRST_RETRY_MS]).toEqual([...role.FIRST_RETRY_MS]);
    expect(proxy.FIRST_RETRY_FOR_MS).toBe(role.FIRST_RETRY_FOR_MS);
    expect(proxy.FIRST_RETRY_JITTER).toBe(role.FIRST_RETRY_JITTER);
    for (const soon of [false, true]) {
      for (const failingMs of [0, 30_000, 59_999, 60_000, 600_000]) {
        for (const random of [0, 0.25, 0.5, 0.999]) {
          for (let failures = 1; failures <= 8; failures += 1) {
            expect(
              proxy.retryWait(
                failures,
                failingMs,
                soon,
                undefined,
                () => random,
              ),
            ).toBe(
              role.retryWait(
                failures,
                failingMs,
                soon,
                undefined,
                () => random,
              ),
            );
          }
        }
      }
    }
  });

  test("soon: 250 ms, 500 ms, then a second, for a minute of failures; else, and after it, 5 seconds", () => {
    const even = () => 0.5;
    const waits = (failingMs: number, soon: boolean) =>
      [1, 2, 3, 4, 10].map((failures) =>
        proxy.retryWait(failures, failingMs, soon, undefined, even),
      );
    expect(waits(0, true)).toEqual([250, 500, 1_000, 1_000, 1_000]);
    expect(waits(59_999, true)).toEqual([250, 500, 1_000, 1_000, 1_000]);
    expect(waits(60_000, true)).toEqual([5_000, 5_000, 5_000, 5_000, 5_000]);
    expect(waits(0, false)).toEqual([5_000, 5_000, 5_000, 5_000, 5_000]);
    // A shorter pause asked for is never lengthened by the first ones.
    expect(proxy.retryWait(1, 0, true, 10, even)).toBe(10);
  });

  test("each soon wait is up to a quarter shorter or longer, at random", () => {
    for (const [failures, base] of [
      [1, 250],
      [2, 500],
      [3, 1_000],
    ] as const) {
      expect(proxy.retryWait(failures, 0, true, undefined, () => 0)).toBe(
        Math.round(base * 0.75),
      );
      // The top of [0, 1) is never reached: just under a quarter longer.
      expect(
        proxy.retryWait(failures, 0, true, undefined, () => 0.999_999),
      ).toBe(Math.round(base * (0.75 + 0.5 * 0.999_999)));
    }
    const seen = new Set<number>();
    for (let i = 0; i < 200; i += 1) seen.add(proxy.retryWait(3, 0, true));
    for (const wait of seen) {
      expect(wait).toBeGreaterThanOrEqual(750);
      expect(wait).toBeLessThanOrEqual(1_250);
    }
    expect(seen.size).toBeGreaterThan(10);
    // The pause has none.
    expect(proxy.retryWait(3, 0, false, undefined, () => 0)).toBe(5_000);
  });
});
