import type { BudgetOwnerKind, SessionAttention } from "@werft-ai/contracts";

const WHOSE: Readonly<Record<BudgetOwnerKind, string>> = {
  user: "requester's",
  team: "agent team's",
  agent: "agent's",
};

/**
 * A session's attention after a budget account refused one of its calls.
 * With `reserveCostUsd` only the call's reserve took the account over its
 * line, and the attention says so, with the amounts only when `seesAmounts`:
 * the reader may read the agent's budget. `timeZone` is where its month
 * lifts, and `liftsOn` the day there; a refusal kept with none says nothing
 * of it.
 */
export function budgetAccountAttention(
  refused: {
    owner: BudgetOwnerKind;
    reserveCostUsd: number | null;
    budgetLeftUsd?: number | null;
    budgetLinePercent?: number;
    timeZone?: string | null;
    liftsOn?: string | null;
    /** The agent has no budget at all, which no month lifts. */
    zero?: boolean;
    /** Other calls held what the call needed, which their end lifts. */
    held?: boolean;
  },
  seesAmounts: boolean,
): SessionAttention {
  if (refused.zero) {
    return {
      code: "BUDGET_EXCEEDED",
      reason:
        "The agent has no monthly budget, so its model call was refused; a workspace owner has to set one",
      budget_owner: refused.owner,
      budget_zero: true,
    };
  }
  const whose = WHOSE[refused.owner];
  const reserve = refused.reserveCostUsd;
  const left = refused.budgetLeftUsd ?? null;
  return {
    code: "BUDGET_EXCEEDED",
    reason: `The ${whose} monthly budget account refused a model call${
      reserve === null
        ? ""
        : refused.held
          ? ": other calls held what is left of it"
          : ": the call's highest expected cost goes past what is left of it"
    }`,
    budget_owner: refused.owner,
    ...(reserve === null ? {} : { budget_short: true }),
    ...(refused.held ? { budget_held: true } : {}),
    ...(reserve === null || !seesAmounts
      ? {}
      : {
          budget_reserve_cost_usd: reserve.toFixed(6),
          ...(left === null ? {} : { budget_left_usd: left.toFixed(6) }),
          ...(left === null || refused.budgetLinePercent === undefined
            ? {}
            : { budget_line_percent: refused.budgetLinePercent }),
        }),
    ...(refused.timeZone ? { budget_time_zone: refused.timeZone } : {}),
    ...(refused.liftsOn ? { budget_lifts_on: refused.liftsOn } : {}),
  };
}
