import { describe, expect, test } from "bun:test";
import type { BudgetRootKind } from "@werft-ai/contracts";
import type { BudgetLimit } from "./budget-accounts.ts";
import { budgetAlertLines } from "./budget-alerts.ts";

const lines = (input: {
  rootKind: BudgetRootKind;
  spent: number;
  reserved?: number;
  short?: boolean;
  limit?: BudgetLimit | null;
}) =>
  budgetAlertLines({
    rootKind: input.rootKind,
    limit: input.limit === undefined ? { costUsd: 10 } : input.limit,
    held: {
      spent: { costUsd: input.spent, tokens: 0 },
      reserved: { costUsd: 0, tokens: 0 },
    },
    reserved: { costUsd: input.reserved ?? 0, tokens: 0 },
    refusedShort: input.short ?? false,
  }).map(({ line, short }) => (short ? `${line} short` : `${line}`));

const PEOPLE = ["user", "key", "slack_bot"] as const;

describe("budgetAlertLines", () => {
  test("a held reserve that stays under 80% reaches no line", () => {
    expect(lines({ rootKind: "user", spent: 5, reserved: 2.99 })).toEqual([]);
    expect(lines({ rootKind: "none", spent: 7.9 })).toEqual([]);
  });

  test("a held reserve that takes the account to 80% reaches 80 only", () => {
    expect(lines({ rootKind: "user", spent: 7, reserved: 1 })).toEqual(["80"]);
    expect(lines({ rootKind: "key", spent: 7.5, reserved: 2.4 })).toEqual([
      "80",
    ]);
  });

  test("the agent's own call refused for its size under 80% stops short of 80, and past it is at 80", () => {
    expect(lines({ rootKind: "none", spent: 6, short: true })).toEqual([
      "80 short",
    ]);
    expect(lines({ rootKind: "none", spent: 8 })).toEqual(["80"]);
  });

  test("a call others asked for, refused for its size, stops short of 100, with 80 when the account is past it", () => {
    for (const rootKind of PEOPLE) {
      expect(lines({ rootKind, spent: 9, short: true })).toEqual([
        "80",
        "100 short",
      ]);
      expect(lines({ rootKind, spent: 5, short: true })).toEqual(["100 short"]);
    }
  });

  test("a call refused once the account is at the whole budget is at both, whoever asked", () => {
    for (const rootKind of [...PEOPLE, "none"] as const) {
      expect(lines({ rootKind, spent: 10 })).toEqual(["80", "100"]);
    }
  });

  test("a budget of 0, or none, reaches no line, refused or not", () => {
    for (const limit of [null, { costUsd: 0 }]) {
      for (const short of [true, false]) {
        for (const rootKind of ["none", "user"] as const) {
          expect(lines({ rootKind, spent: 100, short, limit })).toEqual([]);
        }
      }
    }
  });
});
