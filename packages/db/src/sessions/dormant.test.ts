import { describe, expect, test } from "bun:test";
import { ADMISSION_STATE_VALUES } from "@werft-ai/contracts";
import {
  type TimeRuleFacts,
  type TimeRuleVerdict,
  timeRuleVerdict,
} from "./dormant.ts";

/** Every combination of what the verdict reads. */
function everyFact(): TimeRuleFacts[] {
  const facts: TimeRuleFacts[] = [];
  for (const task of [false, true]) {
    for (const admissionState of ADMISSION_STATE_VALUES) {
      for (const due of ["none", "idle", "quiet"] as const) {
        for (const turn of ["none", "queued", "running"] as const) {
          for (const bound of [false, true]) {
            for (const restorable of [false, true]) {
              for (const dormant of [false, true]) {
                facts.push({
                  task,
                  admissionState,
                  due,
                  turn,
                  bound,
                  restorable,
                  dormant,
                });
              }
            }
          }
        }
      }
    }
  }
  return facts;
}

/**
 * The transition table of docs/architecture/state-machines.md, a row each,
 * written apart from the verdict: the first row a session matches wins.
 */
const TABLE: [
  row: string,
  matches: (f: TimeRuleFacts) => boolean,
  verdict: TimeRuleVerdict,
][] = [
  ["no task, or nothing due", (f) => !f.task || f.due === "none", "hold"],
  ["a turn running", (f) => f.turn === "running", "hold"],
  [
    "recovery_required, idle days out, its execution gone",
    (f) =>
      f.admissionState === "recovery_required" && f.due === "idle" && !f.bound,
    "close",
  ],
  [
    "recovery_required otherwise",
    (f) => f.admissionState === "recovery_required",
    "hold",
  ],
  [
    "active, paused or stopped, nothing queued or bound, not yet set aside",
    (f) =>
      ["active", "paused", "stopped"].includes(f.admissionState) &&
      f.turn === "none" &&
      !f.bound &&
      !f.dormant &&
      f.restorable,
    "set_aside",
  ],
  [
    "the same, but its workspace holds work no checkpoint covers",
    (f) =>
      ["active", "paused", "stopped"].includes(f.admissionState) &&
      f.turn === "none" &&
      !f.bound &&
      !f.dormant,
    "unrestorable",
  ],
  ["anything else", () => true, "hold"],
];

describe("timeRuleVerdict, every combination of what it reads", () => {
  const facts = everyFact();

  test("answers as the transition table, row by row, for all 1296", () => {
    expect(facts).toHaveLength(2 * 9 * 3 * 3 * 2 * 2 * 2);
    const differing = facts.flatMap((f) => {
      const row = TABLE.find(([, matches]) => matches(f));
      const verdict = timeRuleVerdict(f);
      return row?.[2] === verdict ? [] : [{ f, row: row?.[0], verdict }];
    });
    expect(differing).toEqual([]);
  });

  test("sets aside 6, holds 6 for their checkpoint, closes 8, and leaves the rest", () => {
    const counts: Record<string, number> = {};
    for (const f of facts) {
      const verdict = timeRuleVerdict(f);
      counts[verdict] = (counts[verdict] ?? 0) + 1;
    }
    expect(counts).toEqual({
      set_aside: 6,
      unrestorable: 6,
      close: 8,
      hold: 1276,
    });
  });

  test("never closes anything but a task left to a recovery decision, and never sets that one aside", () => {
    for (const f of facts) {
      const verdict = timeRuleVerdict(f);
      if (verdict === "close") {
        expect(f.admissionState).toBe("recovery_required");
      }
      if (f.admissionState === "recovery_required") {
        expect(verdict === "set_aside" || verdict === "unrestorable").toBe(
          false,
        );
      }
    }
  });

  test("never sets aside one already set aside, with a turn queued or running, or with an execution bound", () => {
    for (const f of facts) {
      if (f.dormant || f.turn !== "none" || f.bound) {
        expect({ f, verdict: timeRuleVerdict(f) }).not.toEqual({
          f,
          verdict: "set_aside",
        });
      }
    }
  });

  test("a recovery decision waits its full idle days: the quiet days set nothing off", () => {
    expect(
      timeRuleVerdict({
        task: true,
        admissionState: "recovery_required",
        due: "quiet",
        turn: "none",
        bound: false,
        restorable: true,
        dormant: false,
      }),
    ).toBe("hold");
  });
});
