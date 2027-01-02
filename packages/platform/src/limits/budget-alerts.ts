import type { AgentBudgetAlertLine } from "@werft-ai/contracts";
import {
  type BudgetHeld,
  type BudgetLimit,
  type BudgetRefusalReason,
  reachesBudgetShare,
} from "./budget-accounts.ts";
import type { BudgetAmount } from "./ports/budget-ledger.ts";

/**
 * A line of an agent's budget the account reached: 80 is told of ahead and
 * stops nothing, at 100 all its work stops. `short`: that stop came before
 * the whole was spent, as no call fits in what is left.
 */
export type BudgetAlert = { line: AgentBudgetAlertLine; short: boolean };

/**
 * The lines of an agent's budget one reserve reached. 80: what the account
 * spent and holds, this reserve included when it was held, comes to that
 * share. 100: the reserve was refused and its agent stops with it
 * (`stoppedBy`). A budget of 0 has no line: its agent never ran, so nothing
 * of it stopped.
 */
export function budgetAlertLines(input: {
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
  /** What this reserve added to the account; nothing when refused. */
  reserved: BudgetAmount;
  stoppedBy: Extract<BudgetRefusalReason, "spent" | "reserve"> | null;
}): BudgetAlert[] {
  const { limit, held, reserved: reserve, stoppedBy } = input;
  if (!limit?.costUsd) return [];
  const alerts: BudgetAlert[] = [];
  if (reachesBudgetShare({ limit, held, reserve, percent: 80 })) {
    alerts.push({ line: 80, short: false });
  }
  if (stoppedBy !== null) {
    alerts.push({ line: 100, short: stoppedBy === "reserve" });
  }
  return alerts;
}
