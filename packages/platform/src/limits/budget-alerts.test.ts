import { describe, expect, test } from "bun:test";
import type { BudgetRootKind } from "@werft-ai/contracts";
import { budgetAlertLines } from "./budget-alerts.ts";

const lines = (input: {
  rootKind: BudgetRootKind;
  spent: number;
  reserved?: number;
  refused?: boolean;
  limit?: { costUsd: number | null; tokens: number | null } | null;
}) =>
  budgetAlertLines({
    rootKind: input.rootKind,
    limit:
      input.limit === undefined ? { costUsd: 10, tokens: null } : input.limit,
    held: {
      spent: { costUsd: input.spent, tokens: 0 },
      reserved: { costUsd: 0, tokens: 0 },
    },
    reserved: { costUsd: input.reserved ?? 0, tokens: 0 },
    refusedByBudget: input.refused ?? false,
  });

describe("budgetAlertLines", () => {
  test("a held reserve that stays under 80% reaches no line", () => {
    expect(lines({ rootKind: "user", spent: 5, reserved: 2.99 })).toEqual([]);
    expect(lines({ rootKind: "none", spent: 7.9 })).toEqual([]);
  });

  test("a held reserve that takes the account to 80% reaches 80 only", () => {
    expect(lines({ rootKind: "user", spent: 7, reserved: 1 })).toEqual([80]);
    expect(lines({ rootKind: "key", spent: 7.5, reserved: 2.4 })).toEqual([80]);
  });

  test("the agent's own call refused by the budget is 80, though the account is under it", () => {
    expect(lines({ rootKind: "none", spent: 6, refused: true })).toEqual([80]);
  });

  test("a call others asked for, refused by the budget, is 100, with 80 when the account is past it", () => {
    for (const rootKind of ["user", "key", "slack_bot"] as const) {
      expect(lines({ rootKind, spent: 9, refused: true })).toEqual([80, 100]);
      expect(lines({ rootKind, spent: 5, refused: true })).toEqual([100]);
    }
  });

  test("the agent's own call refused once the account is at the whole budget is both", () => {
    expect(lines({ rootKind: "none", spent: 10, refused: true })).toEqual([
      80, 100,
    ]);
  });

  test("a budget of 0, or none, reaches no line, refused or not", () => {
    for (const limit of [
      null,
      { costUsd: null, tokens: null },
      { costUsd: 0, tokens: null },
    ]) {
      for (const refused of [true, false]) {
        for (const rootKind of ["none", "user"] as const) {
          expect(lines({ rootKind, spent: 100, refused, limit })).toEqual([]);
        }
      }
    }
  });
});
