import type { AgentBudgetAlertLine, BudgetRootKind } from "@werft-ai/contracts";
import {
  admitsBudgetReserve,
  type BudgetHeld,
  type BudgetLimit,
} from "./budget-accounts.ts";
import type { BudgetAmount } from "./ports/budget-ledger.ts";

/**
 * A line of an agent's budget the account reached, or, `short`, work stopped
 * before the line because one call costs more than is left under it.
 */
export type BudgetAlert = { line: AgentBudgetAlertLine; short: boolean };

/**
 * The lines of an agent's budget one reserve reached, judged as the reserve
 * judged it. Reached: what the account spent and holds, this reserve included
 * when it was held, comes to the line of the agent's own work (80) or to the
 * whole budget (100), which no held reserve does, as admitsBudgetReserve
 * refuses it. Short: the account is under the line, and a call held to it (80:
 * the agent's own; 100: a person's, a key's, a Slack bot's) was refused for
 * its own size. A budget of 0 has no line: its agent never ran, so nothing of
 * it stopped.
 */
export function budgetAlertLines(input: {
  rootKind: BudgetRootKind;
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
  /** What this reserve added to the account; nothing when refused. */
  reserved: BudgetAmount;
  /** The reserve was refused though money is left: it is less than the call. */
  refusedShort: boolean;
}): BudgetAlert[] {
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
  const alerts: BudgetAlert[] = [];
  if (reached("none")) alerts.push({ line: 80, short: false });
  else if (own && input.refusedShort) alerts.push({ line: 80, short: true });
  if (reached("user")) alerts.push({ line: 100, short: false });
  else if (!own && input.refusedShort) alerts.push({ line: 100, short: true });
  return alerts;
}
