import type { AgentBudgetAlertLine, BudgetRootKind } from "@werft-ai/contracts";
import {
  admitsBudgetReserve,
  type BudgetHeld,
  type BudgetLimit,
} from "./budget-accounts.ts";
import type { BudgetAmount } from "./ports/budget-ledger.ts";

/**
 * The lines of an agent's budget one reserve reached, judged as the reserve
 * judged it. 80: what the account spent and holds, this reserve included when
 * it was held, reaches the line of the agent's own work, or a call of that
 * work was refused by the budget. 100: a call held to the whole budget (a
 * person's, a key's, a Slack bot's) was refused by it. A held reserve never
 * reaches 100, as admitsBudgetReserve refuses one that would. A budget of 0
 * has no line: its agent never ran, so nothing of it stopped.
 */
export function budgetAlertLines(input: {
  rootKind: BudgetRootKind;
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
  /** What this reserve added to the account; nothing when refused. */
  reserved: BudgetAmount;
  refusedByBudget: boolean;
}): AgentBudgetAlertLine[] {
  const { limit } = input;
  if (!limit?.costUsd) return [];
  // The reserve goes in as one more amount, summed as the reserve summed it.
  const reached = (rootKind: BudgetRootKind) =>
    !admitsBudgetReserve({
      rootKind,
      limit,
      held: input.held,
      reserve: input.reserved,
    });
  const own = input.rootKind === "none";
  const lines: AgentBudgetAlertLine[] = [];
  if (reached("none") || (own && input.refusedByBudget)) lines.push(80);
  if (reached("user") || (!own && input.refusedByBudget)) lines.push(100);
  return lines;
}
