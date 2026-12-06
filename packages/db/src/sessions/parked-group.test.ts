import { describe, expect, test } from "bun:test";
import { ADMISSION_STATE_VALUES } from "@werft-ai/contracts";
import { type ParkExpiryFacts, parkExpiryOutcome } from "./parked-group.ts";

function* everyFact(): Generator<ParkExpiryFacts> {
  for (const admission of ADMISSION_STATE_VALUES)
    for (const pauseReason of [null, "awaiting_input", "emergency_stopped"])
      for (const group of ["waiting", "answered", "expired"] as const)
        yield { admission, pauseReason, group };
}

describe("parkExpiryOutcome, every case", () => {
  const cells = [...everyFact()];
  const carried = cells.filter(
    (facts) => parkExpiryOutcome(facts) === "carry_on",
  );

  test("covers 9 × 3 × 3 cases", () => {
    expect(cells.length).toBe(9 * 3 * 3);
  });

  test("a group someone can still answer is held in every case", () => {
    for (const facts of cells.filter((facts) => facts.group === "waiting")) {
      expect(parkExpiryOutcome(facts)).toBe("hold");
    }
  });

  test("carries on only a drain park's closed group and a system park's, answered or all-expired", () => {
    expect(carried.filter((facts) => facts.admission !== "active")).toEqual([
      { admission: "paused", pauseReason: "awaiting_input", group: "answered" },
      { admission: "paused", pauseReason: "awaiting_input", group: "expired" },
    ]);
    expect(
      carried.filter((facts) => facts.admission === "active"),
    ).toHaveLength(3 * 2);
  });

  test("a pause a person took over (no pause reason) or an emergency stop holds an all-expired group", () => {
    for (const pauseReason of [null, "emergency_stopped"]) {
      for (const admission of ["pausing", "paused"] as const) {
        expect(
          parkExpiryOutcome({ admission, pauseReason, group: "expired" }),
        ).toBe("hold");
      }
    }
  });
});
