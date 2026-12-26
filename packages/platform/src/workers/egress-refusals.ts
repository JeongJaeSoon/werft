import type { BudgetOwnerKind, SessionRefusedLimit } from "@werft-ai/contracts";
import type {
  BudgetRefusedAmounts,
  MeteredCallRefused,
  ProviderExchangeOpenResult,
} from "../limits/index.ts";
import { WorkerGatewayError } from "./worker-gateway.ts";

/** What a budget refusal was judged on, as the log names it. */
export const refusedAmountFields = (
  amounts: BudgetRefusedAmounts | undefined,
): Record<string, number | undefined> =>
  amounts === undefined
    ? {}
    : {
        reserve_usd: amounts.reserveUsd,
        budget_spent_usd: amounts.spentUsd,
        budget_held_usd: amounts.heldUsd,
        budget_limit_usd: amounts.limitUsd ?? undefined,
      };

/** The `reason_code` a budget refusal of an exchange's open names its refuser by. */
export const EXCHANGE_REFUSED_BY = {
  session: "session_limit",
  account: "budget_account",
} as const;

/**
 * A provider call's open its session or its budget account would not hold:
 * the answer the proxy gets, and which record keeps the refusal where the
 * session's attention reads it.
 */
export function exchangeBudgetRefusal(
  refused: Extract<ProviderExchangeOpenResult, { outcome: "budget_exceeded" }>,
):
  | { keep: "session"; limit: SessionRefusedLimit; error: WorkerGatewayError }
  | {
      keep: "account";
      owner: BudgetOwnerKind | null;
      reserveCostUsd?: number;
      budgetLeftUsd?: number;
      budgetZero?: true;
      budgetHeld?: true;
      error: WorkerGatewayError;
    } {
  if (refused.by === "session") {
    return {
      keep: "session",
      limit: refused.limit ?? "spend",
      error: new WorkerGatewayError(
        403,
        "BUDGET_EXCEEDED",
        refused.limit === "unknown_price_tokens"
          ? "The call's model has no known price, or an earlier call of this session had a cost that could not be counted: a session on a connection that bills calls no model then"
          : "The session's spend with this call's reserve reaches its cost or token limit",
        false,
        undefined,
        EXCHANGE_REFUSED_BY.session,
      ),
    };
  }
  return {
    keep: "account",
    owner: refused.owner,
    ...(refused.reserveCostUsd === undefined
      ? {}
      : { reserveCostUsd: refused.reserveCostUsd }),
    ...(refused.budgetLeftUsd === undefined
      ? {}
      : { budgetLeftUsd: refused.budgetLeftUsd }),
    ...(refused.budgetZero ? { budgetZero: true } : {}),
    ...(refused.budgetHeld ? { budgetHeld: true } : {}),
    error: new WorkerGatewayError(
      403,
      "BUDGET_EXCEEDED",
      refused.budgetZero
        ? "The agent has no monthly budget; a workspace admin has to set one"
        : refused.budgetHeld
          ? "Other calls hold what is left of the budget account this call is charged to"
          : "The budget account this call is charged to cannot hold its reserve",
      false,
      undefined,
      EXCHANGE_REFUSED_BY.account,
      undefined,
      { budget_owner: refused.owner },
    ),
  };
}

/**
 * A turn's call refused with nothing held: the turn ends on it, and its
 * permit keeps why. What the authorizer logs and answers.
 */
export function meteredCallRefusal(refused: MeteredCallRefused): {
  level: "info" | "warn";
  fields: Record<string, string | number | undefined>;
  error: WorkerGatewayError;
} {
  if (refused.outcome === "count_limited") {
    // A runtime that got past its own count of the turn's calls.
    return {
      level: "warn",
      fields: { turn_id: refused.permitId, refused_by: "turn_limit" },
      error: new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The conversation turn has made as many provider calls as a turn may",
        false,
        undefined,
        "conversation_turn_call_limit",
      ),
    };
  }
  if (refused.outcome === "refused") {
    return {
      level: "info",
      fields: {
        turn_id: refused.permitId,
        refused_by:
          refused.by === "unknown_price_tokens"
            ? "unknown_price_tokens"
            : "budget",
        budget_root_kind: refused.rootKind,
        budget_account_id: refused.accountId ?? undefined,
        ...(refused.held ? { budget_reason: "held" } : {}),
        ...refusedAmountFields(refused.amounts),
      },
      error: new WorkerGatewayError(
        403,
        "BUDGET_EXCEEDED",
        refused.by === "unknown_price_tokens"
          ? "The call's model has no known price, which a connection that bills never calls; or a call of the turn's budget account (its agent's, with no account) this month had a cost that could not be counted, which refuses its calls on such a connection until the 1st of next month (UTC)"
          : "The turn's budget account cannot hold this call's reserve",
      ),
    };
  }
  return {
    level: "info",
    fields: {
      turn_id: refused.permitId,
      refused_by: "concurrency",
      limit: refused.limit,
      in_progress: refused.inProgress,
      unknown: refused.unknown,
    },
    error: new WorkerGatewayError(
      403,
      "FORBIDDEN",
      "Too many conversation calls are in progress",
      false,
      undefined,
      `conversation_call_limit_${refused.limit}`,
    ),
  };
}
