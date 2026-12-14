import type { BudgetOwnerKind, SessionAttention } from "@werft-ai/contracts";

/**
 * A session's attention after a budget account refused one of its calls.
 * With `reserveCostUsd` only the call's reserve took the account over its
 * line, and the attention says so at that cost.
 */
export function budgetAccountAttention(refused: {
  owner: BudgetOwnerKind;
  reserveCostUsd: number | null;
}): SessionAttention {
  const whose = refused.owner === "user" ? "requester's" : "agent team's";
  const reserve = refused.reserveCostUsd;
  return {
    code: "BUDGET_EXCEEDED",
    reason: `The ${whose} monthly budget account refused a model call${
      reserve === null
        ? ""
        : ": the call's highest expected cost goes past what is left of it"
    }`,
    budget_owner: refused.owner,
    ...(reserve === null
      ? {}
      : { budget_reserve_cost_usd: reserve.toFixed(6) }),
  };
}
