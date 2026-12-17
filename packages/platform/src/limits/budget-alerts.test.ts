import { describe, expect, test } from "bun:test";
import type { BudgetRootKind } from "@werft-ai/contracts";
import { budgetAlertLines } from "./budget-alerts.ts";

const NOTHING = { costUsd: 0, tokens: 0 };
const LIMIT = { costUsd: 10, tokens: null };

const lines = (input: {
  rootKind: BudgetRootKind;
  spent: number;
  reserved?: number;
  refusedByLimit?: boolean;
  limit?: { costUsd: number | null; tokens: number | null } | null;
}) =>
  budgetAlertLines({
    rootKind: input.rootKind,
    limit: input.limit === undefined ? LIMIT : input.limit,
    held: { spent: { costUsd: input.spent, tokens: 0 }, reserved: NOTHING },
    reserved: { costUsd: input.reserved ?? 0, tokens: 0 },
    refusedByLimit: input.refusedByLimit ?? false,
  });

describe("budgetAlertLines", () => {
  test("a held reserve that stays under 80% reaches no line", () => {
    expect(lines({ rootKind: "user", spent: 5, reserved: 2.99 })).toEqual([]);
    expect(lines({ rootKind: "none", spent: 7.9, reserved: 0 })).toEqual([]);
  });

  test("a held reserve that takes the account to 80% reaches 80 only", () => {
    expect(lines({ rootKind: "user", spent: 7, reserved: 1 })).toEqual([80]);
    expect(lines({ rootKind: "key", spent: 7.5, reserved: 2.4 })).toEqual([80]);
  });

  test("the agent's own call refused by the limit is 80, though the account is under it", () => {
    expect(lines({ rootKind: "none", spent: 6, refusedByLimit: true })).toEqual(
      [80],
    );
  });

  test("a person's call refused by the limit is 100, with 80 when the account is past it", () => {
    expect(lines({ rootKind: "user", spent: 9, refusedByLimit: true })).toEqual(
      [80, 100],
    );
    expect(lines({ rootKind: "user", spent: 5, refusedByLimit: true })).toEqual(
      [100],
    );
  });

  test("the agent's own call refused once the account is at the whole limit is both", () => {
    expect(
      lines({ rootKind: "none", spent: 10, refusedByLimit: true }),
    ).toEqual([80, 100]);
  });

  test("no limit, or a limit with neither part, reaches no line, refused or not", () => {
    for (const limit of [null, { costUsd: null, tokens: null }]) {
      expect(
        lines({ rootKind: "none", spent: 100, refusedByLimit: true, limit }),
      ).toEqual([]);
      expect(lines({ rootKind: "user", spent: 100, limit })).toEqual([]);
    }
  });

  test("the tokens part reaches a line as the cost part does", () => {
    expect(
      budgetAlertLines({
        rootKind: "user",
        limit: { costUsd: null, tokens: 1000 },
        held: { spent: { costUsd: 0, tokens: 700 }, reserved: NOTHING },
        reserved: { costUsd: 0, tokens: 100 },
        refusedByLimit: false,
      }),
    ).toEqual([80]);
  });
});
