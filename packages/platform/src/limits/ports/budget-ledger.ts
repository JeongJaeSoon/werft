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
  // agent's budget is 0, what the account spent and holds reached its line,
  // or this call's reserve (its cost as judged, null when it holds no
  // amount) took it over.
  | {
      outcome: "refused";
      accountId: BudgetAccountId | null;
      by?: "unknown_price_tokens";
      alsoBy?: "unknown_price_tokens";
      limitBy?:
        | { reason: "zero" | "spent" }
        | {
            reason: "reserve";
            reserveCostUsd: number | null;
            /** What was left under the line, with `reserveCostUsd`. */
            leftUsd: number | null;
          };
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
