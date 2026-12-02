import { describe, expect, test } from "bun:test";
import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";
import { type LeaseLoss, leaseLossPassed } from "./lease-loss.ts";

const refusedLate: LeaseLoss = {
  attempts: [{ state: "lost" }],
  lateStatuses: [409, 401],
  log: [{ event: "worker.stopping", kind: "lost", reason: "lease lost: 409" }],
  exitCode: WORKER_EXIT_LEASE_LOST,
};

const gaveUpFirst: LeaseLoss = {
  ...refusedLate,
  lateStatuses: [],
  log: [
    {
      event: "worker.stopping",
      kind: "lost",
      reason:
        "lease given up 10000ms before it runs out: no beat renewed it in time",
    },
  ],
};

describe("gate D's lease-loss verdict", () => {
  test("late gateway calls that were all refused pass", () => {
    expect(leaseLossPassed(refusedLate)).toBe(true);
  });

  test("no late call passes when the worker gave the lease up itself on waking", () => {
    expect(leaseLossPassed(gaveUpFirst)).toBe(true);
  });

  test("a late call the gateway answered fails, whichever way the worker stopped", () => {
    for (const seen of [refusedLate, gaveUpFirst]) {
      for (const status of [200, 404, 500, null]) {
        expect(
          leaseLossPassed({
            ...seen,
            lateStatuses: [...seen.lateStatuses, status],
          }),
        ).toBe(false);
      }
    }
  });

  test("no late call and a loss of another kind is no evidence", () => {
    expect(leaseLossPassed({ ...refusedLate, lateStatuses: [] })).toBe(false);
  });

  test("an attempt not lost, a release, a missing stop or another exit fails", () => {
    for (const seen of [refusedLate, gaveUpFirst]) {
      expect(
        leaseLossPassed({ ...seen, attempts: [{ state: "running" }] }),
      ).toBe(false);
      expect(
        leaseLossPassed({
          ...seen,
          log: [...seen.log, { event: "worker.released" }],
        }),
      ).toBe(false);
      expect(leaseLossPassed({ ...seen, log: [] })).toBe(false);
      expect(leaseLossPassed({ ...seen, exitCode: 0 })).toBe(false);
    }
  });
});
