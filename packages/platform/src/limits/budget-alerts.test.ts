import { describe, expect, test } from "bun:test";
import type { BudgetLimit } from "./budget-accounts.ts";
import { budgetAlertLines } from "./budget-alerts.ts";

const lines = (input: {
  spent: number;
  reserved?: number;
  stoppedBy?: "spent" | "reserve" | undefined;
  limit?: BudgetLimit | null;
}) =>
  budgetAlertLines({
    limit: input.limit === undefined ? { costUsd: 10 } : input.limit,
    held: {
      spent: { costUsd: input.spent, tokens: 0 },
      reserved: { costUsd: 0, tokens: 0 },
    },
    reserved: { costUsd: input.reserved ?? 0, tokens: 0 },
    stoppedBy: input.stoppedBy ?? null,
  }).map(({ line, short }) => (short ? `${line} short` : `${line}`));

describe("budgetAlertLines", () => {
  test("80 is told from 80% of the budget, and not at 79%", () => {
    expect(lines({ spent: 7.9 })).toEqual([]);
    expect(lines({ spent: 5, reserved: 2.99 })).toEqual([]);
    expect(lines({ spent: 8 })).toEqual(["80"]);
    expect(lines({ spent: 7, reserved: 1 })).toEqual(["80"]);
  });

  test("100 is told only once the agent stops: with the budget spent, or short of it", () => {
    expect(lines({ spent: 9.9 })).toEqual(["80"]);
    expect(lines({ spent: 10, stoppedBy: "spent" })).toEqual(["80", "100"]);
    expect(lines({ spent: 9, stoppedBy: "reserve" })).toEqual([
      "80",
      "100 short",
    ]);
    expect(lines({ spent: 5, stoppedBy: "reserve" })).toEqual(["100 short"]);
  });

  test("a budget of 0, or none, reaches no line, refused or not", () => {
    for (const limit of [null, { costUsd: 0 }]) {
      for (const stoppedBy of ["spent", "reserve", undefined] as const) {
        expect(lines({ spent: 100, stoppedBy, limit })).toEqual([]);
      }
    }
  });
});
