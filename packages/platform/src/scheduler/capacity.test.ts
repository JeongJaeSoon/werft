import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { idleStopsWanted } from "./capacity.ts";

describe("idleStopsWanted", () => {
  test("a full limit asks one stop per session that would launch, less the workers already going, at most the cap", () => {
    expect(
      idleStopsWanted({
        slotLimit: 3,
        free: 0,
        launchableBlocked: 2,
        stopping: 0,
        perPassCap: 10,
      }),
    ).toEqual({ kind: "request", count: 2 });
    expect(
      idleStopsWanted({
        slotLimit: 20,
        free: 0,
        launchableBlocked: 15,
        stopping: 1,
        perPassCap: 10,
      }),
    ).toEqual({ kind: "request", count: 10 });
    expect(
      idleStopsWanted({
        slotLimit: 3,
        free: 0,
        launchableBlocked: 2,
        stopping: 2,
        perPassCap: 10,
      }),
    ).toEqual({ kind: "none", why: "room_on_its_way" });
  });

  test("asks nothing with no slots, a free slot, or no one to launch", () => {
    const base = {
      slotLimit: 3,
      free: 0,
      launchableBlocked: 2,
      stopping: 0,
      perPassCap: 10,
    };
    expect(idleStopsWanted({ ...base, slotLimit: 0 })).toEqual({
      kind: "none",
      why: "no_slots",
    });
    expect(idleStopsWanted({ ...base, free: 1 })).toEqual({
      kind: "none",
      why: "room_free",
    });
    expect(idleStopsWanted({ ...base, launchableBlocked: 0 })).toEqual({
      kind: "none",
      why: "no_demand",
    });
  });

  const pressure = fc.record({
    slotLimit: fc.integer({ min: 0, max: 50 }),
    free: fc.integer({ min: -5, max: 50 }),
    launchableBlocked: fc.integer({ min: 0, max: 60 }),
    stopping: fc.integer({ min: 0, max: 50 }),
    perPassCap: fc.integer({ min: 0, max: 20 }),
  });

  test("new stops plus those already going never pass the demand, and new ones never the cap", () => {
    assertProperty(
      fc.property(pressure, (p) => {
        const verdict = idleStopsWanted(p);
        const asked = verdict.kind === "request" ? verdict.count : 0;
        expect(asked).toBeLessThanOrEqual(p.perPassCap);
        if (asked > 0) {
          expect(asked + p.stopping).toBeLessThanOrEqual(p.launchableBlocked);
        }
      }),
      { runs: 500 },
    );
  });

  test("no slots or a free slot asks nothing", () => {
    assertProperty(
      fc.property(pressure, (p) => {
        if (p.slotLimit === 0 || p.free > 0) {
          expect(idleStopsWanted(p).kind).toBe("none");
        }
      }),
      { runs: 500 },
    );
  });

  test("short of the cap, it asks exactly for the demand the workers going leave", () => {
    assertProperty(
      fc.property(pressure, (p) => {
        const verdict = idleStopsWanted(p);
        if (
          p.slotLimit > 0 &&
          p.free <= 0 &&
          p.launchableBlocked > p.stopping
        ) {
          expect(verdict).toEqual({
            kind: "request",
            count: Math.min(p.launchableBlocked - p.stopping, p.perPassCap),
          });
        }
      }),
      { runs: 500 },
    );
  });
});
