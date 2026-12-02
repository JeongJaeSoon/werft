import { describe, expect, test } from "bun:test";
import { ADMISSION_STATE_VALUES } from "@werft-ai/contracts";
import { type ParkExpiryFacts, parkExpiryOutcome } from "./parked-group.ts";

function* everyFact(): Generator<ParkExpiryFacts> {
  for (const timedParks of [false, true])
    for (const admission of ADMISSION_STATE_VALUES)
      for (const pauseReason of [null, "awaiting_input", "emergency_stopped"])
        for (const group of ["waiting", "answered", "expired"] as const)
          yield { admission, pauseReason, group, timedParks };
}

describe("parkExpiryOutcome, every case", () => {
  const cells = [...everyFact()];
  const carried = cells.filter(
    (facts) => parkExpiryOutcome(facts) === "carry_on",
  );

  test("covers 2 × 9 × 3 × 3 cases", () => {
    expect(cells.length).toBe(2 * 9 * 3 * 3);
  });

  test("a group someone can still answer is held in every case", () => {
    for (const facts of cells.filter((facts) => facts.group === "waiting")) {
      expect(parkExpiryOutcome(facts)).toBe("hold");
    }
  });

  test("carries on only a drain park's closed group, a system park's answered group, and, on, a system park's all-expired group", () => {
    expect(carried.filter((facts) => facts.admission !== "active")).toEqual([
      {
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "answered",
        timedParks: false,
      },
      {
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "answered",
        timedParks: true,
      },
      {
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "expired",
        timedParks: true,
      },
    ]);
    expect(
      carried.filter((facts) => facts.admission === "active"),
    ).toHaveLength(2 * 3 * 2);
  });

  test("off: an all-expired group under a system park is held for a person's resume, as before", () => {
    expect(
      parkExpiryOutcome({
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "expired",
        timedParks: false,
      }),
    ).toBe("hold");
  });

  test("on: a pause a person took over (no pause reason) or an emergency stop holds an all-expired group", () => {
    for (const pauseReason of [null, "emergency_stopped"]) {
      for (const admission of ["pausing", "paused"] as const) {
        expect(
          parkExpiryOutcome({
            admission,
            pauseReason,
            group: "expired",
            timedParks: true,
          }),
        ).toBe("hold");
      }
    }
  });

  test("on or off is read only for an all-expired group under a system park", () => {
    for (const facts of cells.filter((facts) => !facts.timedParks)) {
      const on = parkExpiryOutcome({ ...facts, timedParks: true });
      const differs = on !== parkExpiryOutcome(facts);
      expect(differs).toBe(
        facts.admission === "paused" &&
          facts.pauseReason === "awaiting_input" &&
          facts.group === "expired",
      );
    }
  });
});
