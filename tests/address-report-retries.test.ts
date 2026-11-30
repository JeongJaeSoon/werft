import { describe, expect, test } from "bun:test";
import * as role from "../apps/control-host/src/api/address-reports.ts";
import * as proxy from "../apps/egress-proxy/src/address-report.ts";

// The egress proxy's image carries no workspace package, so the two
// reporters keep the rule apiece: the waits here are both of theirs.
describe("the waits after an address report that did not land", () => {
  test("the egress proxy and the other reporting processes wait alike", () => {
    expect(proxy.RETRY_MS).toBe(role.RETRY_MS);
    expect([...proxy.FIRST_RETRY_MS]).toEqual([...role.FIRST_RETRY_MS]);
    for (const landed of [false, true]) {
      for (let failures = 1; failures <= 8; failures += 1) {
        expect(proxy.retryWait(failures, landed)).toBe(
          role.retryWait(failures, landed),
        );
      }
    }
  });

  test("before any report lands: 250 ms, 500 ms, then a second; after one has, 5 seconds", () => {
    const waits = (landed: boolean) =>
      [1, 2, 3, 4, 10].map((failures) => proxy.retryWait(failures, landed));
    expect(waits(false)).toEqual([250, 500, 1_000, 1_000, 1_000]);
    expect(waits(true)).toEqual([5_000, 5_000, 5_000, 5_000, 5_000]);
    // A shorter pause asked for is never lengthened by the first ones.
    expect(proxy.retryWait(1, false, 10)).toBe(10);
  });
});
