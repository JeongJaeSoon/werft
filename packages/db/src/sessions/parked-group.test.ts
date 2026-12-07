import { describe, expect, test } from "bun:test";
import { ADMISSION_STATE_VALUES } from "@werft-ai/contracts";
import { type ParkExpiryFacts, parkExpiryOutcome } from "./parked-group.ts";

function* everyFact(): Generator<ParkExpiryFacts> {
  for (const admission of ADMISSION_STATE_VALUES)
    for (const pauseReason of [null, "awaiting_input", "emergency_stopped"])
      for (const group of ["waiting", "answered", "expired"] as const)
        for (const woken of [false, true])
          yield { admission, pauseReason, group, woken };
}

describe("parkExpiryOutcome, every case", () => {
  const cells = [...everyFact()];
  const carried = cells.filter(
    (facts) => parkExpiryOutcome(facts) === "carry_on",
  );

  test("covers 9 × 3 × 3 × 2 cases", () => {
    expect(cells.length).toBe(9 * 3 * 3 * 2);
  });

  test("a group someone can still answer is held in every case", () => {
    for (const facts of cells.filter((facts) => facts.group === "waiting")) {
      expect(parkExpiryOutcome(facts)).toBe("hold");
    }
  });

  test("carries on a drain park's closed group, and a system park's answered group, or its all-expired one once a person acts", () => {
    expect(carried.filter((facts) => facts.admission !== "active")).toEqual([
      {
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "answered",
        woken: false,
      },
      {
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "answered",
        woken: true,
      },
      {
        admission: "paused",
        pauseReason: "awaiting_input",
        group: "expired",
        woken: true,
      },
    ]);
    expect(
      carried.filter((facts) => facts.admission === "active"),
    ).toHaveLength(3 * 2 * 2);
  });

  test("a system park's all-expired group stays paused until a person acts", () => {
    for (const woken of [undefined, false]) {
      expect(
        parkExpiryOutcome({
          admission: "paused",
          pauseReason: "awaiting_input",
          group: "expired",
          ...(woken === undefined ? {} : { woken }),
        }),
      ).toBe("hold");
    }
  });

  test("a pause a person took over (no pause reason) or an emergency stop holds an all-expired group, a person acting or not", () => {
    for (const pauseReason of [null, "emergency_stopped"]) {
      for (const admission of ["pausing", "paused"] as const) {
        for (const woken of [false, true]) {
          expect(
            parkExpiryOutcome({
              admission,
              pauseReason,
              group: "expired",
              woken,
            }),
          ).toBe("hold");
        }
      }
    }
  });
});
