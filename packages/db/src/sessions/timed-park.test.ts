import { describe, expect, test } from "bun:test";
import { ADMISSION_STATE_VALUES } from "@werft-ai/contracts";
import {
  type TimedParkFacts,
  timedParkDecision,
  timedParkTerms,
} from "./timed-park.ts";

const BOOLS = [false, true] as const;

function* everyFact(): Generator<TimedParkFacts> {
  for (const enabled of BOOLS)
    for (const admission of ADMISSION_STATE_VALUES)
      for (const pauseReason of [null, "awaiting_input", "emergency_stopped"])
        for (const turnLive of BOOLS)
          for (const answerInFlight of BOOLS)
            for (const interruptPending of BOOLS)
              for (const checkpointValid of BOOLS)
                for (const parkAt of ["none", "future", "due"] as const)
                  yield {
                    enabled,
                    admission,
                    pauseReason,
                    turnLive,
                    answerInFlight,
                    interruptPending,
                    checkpointValid,
                    parkAt,
                  };
}

describe("timedParkDecision, every case", () => {
  const cells = [...everyFact()];

  test("covers 2 × 9 × 3 × 2 × 2 × 2 × 2 × 3 cases", () => {
    expect(cells.length).toBe(2 * 9 * 3 * 2 * 2 * 2 * 2 * 3);
  });

  test("parks in one case only: on, active, paused by nobody, live turn, no answer or interrupt, a checkpoint, due", () => {
    const parks = cells.filter((facts) => timedParkDecision(facts) === "park");
    expect(parks).toEqual([
      {
        enabled: true,
        admission: "active",
        pauseReason: null,
        turnLive: true,
        answerInFlight: false,
        interruptPending: false,
        checkpointValid: true,
        parkAt: "due",
      },
    ]);
  });

  test("drops the park time only when it is due, on, and the checkpoint is gone", () => {
    for (const facts of cells) {
      expect(timedParkDecision(facts) === "drop").toBe(
        facts.enabled && facts.parkAt === "due" && !facts.checkpointValid,
      );
    }
  });

  test("off, nothing is parked or dropped: rows stay as written for when it is on again", () => {
    for (const facts of cells.filter((facts) => !facts.enabled)) {
      expect(timedParkDecision(facts)).toBe("wait");
    }
  });
});

describe("timedParkTerms", () => {
  const SETTINGS = { parkAfterMs: 300_000, parkedTtlMs: 604_800_000 };
  const base = {
    settings: SETTINGS,
    checkpoint: true,
    personAsked: true,
    override: null,
    liveTtlMs: 1_800_000,
  };

  test("a person's request with a checkpoint parks after five minutes and expires after seven days", () => {
    expect(timedParkTerms(base)).toEqual({
      parkAfterMs: 300_000,
      parkedTtlMs: 604_800_000,
    });
  });

  test("off, or a worker that cannot park on a timer, gets none", () => {
    expect(timedParkTerms({ ...base, settings: undefined })).toBeNull();
  });

  test("no approval-wait checkpoint, none: there is nothing to park on", () => {
    expect(timedParkTerms({ ...base, checkpoint: false })).toBeNull();
  });

  test("a turn no person asked parks at once", () => {
    expect(timedParkTerms({ ...base, personAsked: false })?.parkAfterMs).toBe(
      0,
    );
  });

  test("the session's own waits shorten the installation's and never lengthen them", () => {
    expect(
      timedParkTerms({
        ...base,
        override: { park_after_seconds: 60, expire_after_seconds: 86_400 },
      }),
    ).toEqual({ parkAfterMs: 60_000, parkedTtlMs: 86_400_000 });
    expect(
      timedParkTerms({
        ...base,
        settings: { parkAfterMs: 120_000, parkedTtlMs: 3_600_000 },
        override: { park_after_seconds: 600, expire_after_seconds: 604_800 },
      }),
    ).toEqual({ parkAfterMs: 120_000, parkedTtlMs: 3_600_000 });
    expect(
      timedParkTerms({ ...base, override: { park_after_seconds: 0 } })
        ?.parkAfterMs,
    ).toBe(0);
  });

  test("an override it cannot read counts as none", () => {
    expect(
      timedParkTerms({ ...base, override: { park_after_seconds: -1 } }),
    ).toEqual(timedParkTerms(base));
  });

  test("terms where the live wait ends first, or the parked expiry comes before it, are none", () => {
    expect(timedParkTerms({ ...base, liveTtlMs: 300_000 })).toBeNull();
    expect(
      timedParkTerms({ ...base, override: { expire_after_seconds: 600 } }),
    ).toBeNull();
    expect(
      timedParkTerms({
        ...base,
        override: { expire_after_seconds: 1_800 },
      }),
    ).toEqual({ parkAfterMs: 300_000, parkedTtlMs: 1_800_000 });
  });
});
