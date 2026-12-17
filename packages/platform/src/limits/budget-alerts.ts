import type { AgentBudgetAlertLine, BudgetRootKind } from "@werft-ai/contracts";
import {
  admitsBudgetReserve,
  type BudgetHeld,
  type BudgetLimit,
} from "./budget-accounts.ts";
import type { BudgetAmount } from "./ports/budget-ledger.ts";

/**
 * The lines of an agent's budget one reserve reached, judged as the reserve
 * judged it. 80: what the account spends and holds, this reserve included
 * when it was held, reaches the agent's own work's line, or the agent's own
 * call was refused by the limit. 100: a call held to the whole limit (a
 * person's, a key's, a Slack bot's) was refused by it; a held reserve never
 * reaches it, as admitsBudgetReserve refuses one that would. No limit, no
 * line: a refusal for having none tells nobody.
 */
export function budgetAlertLines(input: {
  rootKind: BudgetRootKind;
  limit: BudgetLimit | null;
  held: BudgetHeld | null;
  /** What this reserve added to the account; nothing when refused. */
  reserved: BudgetAmount;
  refusedByLimit: boolean;
}): AgentBudgetAlertLine[] {
  const { limit } = input;
  if (limit === null || (limit.costUsd === null && limit.tokens === null))
    return [];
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
  if (reached("none") || (own && input.refusedByLimit)) lines.push(80);
  if (reached("user") || (!own && input.refusedByLimit)) lines.push(100);
  return lines;
}
