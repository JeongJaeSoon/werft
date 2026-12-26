import type {
  BudgetAccountId,
  BudgetReservationState,
  BudgetRootKind,
} from "@werft-ai/contracts";
import type { BudgetChoice } from "../budget-accounts.ts";

/** Cost in the ledger's unit (USD, as provider_usage) and provider tokens. */
export type BudgetAmount = { costUsd: number; tokens: number };

/**
 * What a call used, as its report says it. `costUsd` is billed; a call no
 * one bills has 0 there and its price in `convertedUsd`.
 */
export type BudgetActual = BudgetAmount & {
  convertedUsd?: number | undefined;
};

/**
 * A call is named by its call id; repeating a reserve, settle or release
 * with the same id changes nothing the first did not.
 */
export type BudgetReserveInput = {
  callId: string;
  workspaceId: string;
  choice: BudgetChoice;
  reserve: BudgetAmount;
  /** No one bills the call: `reserve` is its price, counted as converted. */
  unmetered: boolean;
};

/** What a refused reserve was judged on, in USD. */
export type BudgetRefusedAmounts = {
  reserveUsd: number;
  spentUsd: number;
  /** What other calls held then. */
  heldUsd: number;
  /** The agent's monthly budget; null with no agent to charge. */
  limitUsd: number | null;
};

export type BudgetReserveResult =
  // A new reservation, charged to the account of this month (null: none).
  | {
      outcome: "reserved";
      accountId: BudgetAccountId | null;
      rootKind: BudgetRootKind;
    }
  // The reserve does not fit, or the agent's own work has no limit: no row.
  // `by`: the caller's own judgment (reserveBudgetIn's admitsUnknownPrice)
  // refused it, not the limit. `alsoBy`: the limit refused it, and that
  // judgment did too. `limitBy`, when the limit refused it: whether the
  // agent's budget is 0, other calls hold what this one needs, what the
  // account spent reached its line, or this call's reserve (its cost as
  // judged, null when it holds no amount) is more than what is left.
  // `amounts`, beside it: the sums judged, for the log.
  | {
      outcome: "refused";
      accountId: BudgetAccountId | null;
      by?: "unknown_price_tokens";
      alsoBy?: "unknown_price_tokens";
      limitBy?:
        | { reason: "zero" | "spent" }
        | {
            reason: "held" | "reserve";
            reserveCostUsd: number | null;
            /** What was left under the line, with `reserveCostUsd`. */
            leftUsd: number | null;
          };
      amounts?: BudgetRefusedAmounts;
    }
  // The same reservation again: what became of it.
  | { outcome: "replayed"; state: BudgetReservationState }
  // The id was reserved for another account or another amount.
  | { outcome: "conflict" };

export type BudgetSettleResult =
  | "settled"
  // Already settled: the first settlement stands.
  | "already_settled"
  // Charged without its report first: the difference from what that charged
  // was added as the call's one adjustment, now or by an earlier report.
  | "adjusted"
  | "already_adjusted"
  | "unknown";

export type BudgetReleaseResult =
  | "released"
  | "already_released"
  // Settled first: what it cost stands, and nothing is released.
  | "settled"
  // Its unknown end was closed first: what that charged stands.
  | "resolved"
  | "unknown";
