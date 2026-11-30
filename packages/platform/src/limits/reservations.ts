import type { SessionRefusedLimit } from "@werft-ai/contracts";
import { budgetExceeded, type SessionBudget } from "./installation-limits.ts";
import {
  type BudgetRates,
  budgetCostOf,
  budgetCostOfUnknown,
  budgetRates,
  type PriceSource,
  type ProviderUsage,
  priceProviderUsage,
} from "./model-prices.ts";
import type { HeldSpend } from "./ports/provider-exchange-ledger.ts";

/**
 * The usage a reserve is priced as: every prompt token written to the
 * longest-lived cache, which the tables charge at each model's highest write
 * multiple.
 */
function asReserved(reserve: ProviderUsage): ProviderUsage {
  const prompt = reserve.inputTokens + reserve.cacheCreationInputTokens;
  return {
    ...reserve,
    inputTokens: 0,
    cacheCreationInputTokens: prompt,
    cacheCreation1hInputTokens: prompt,
  };
}

/**
 * A reserve priced as the dearest way the request's own tokens can be charged
 * for the model it names (asReserved). It is an estimate, not a ceiling on the
 * settlement: a dearer model answering or a fee the request did not announce
 * (a web search) settles above it. `pricedBy` is what prices the model the
 * request asked for; one nothing prices reserves no amount.
 */
export function priceReservation(reserve: ProviderUsage): {
  costUsd: number;
  pricedBy: PriceSource;
} {
  return priceProviderUsage(asReserved(reserve));
}

/**
 * What a budget holds for a reserve: its price, or, for a model nothing
 * prices, the same usage at the dearest rates (budgetCostOfUnknown).
 * `estimatedUsd` is that second part.
 */
export function reservationBudget(
  reserve: ProviderUsage,
  rates: () => BudgetRates = budgetRates,
): { costUsd: number; estimatedUsd: number } {
  return budgetCostOf(priceReservation(reserve), asReserved(reserve), rates);
}

export function reservationCostUsd(reserve: ProviderUsage): number {
  return reservationBudget(reserve).costUsd;
}

/** The same sum the provider_usage trigger adds to `provider_tokens`. */
export function reservationTokens(reserve: ProviderUsage): number {
  return (
    reserve.inputTokens +
    reserve.cacheCreationInputTokens +
    reserve.cacheReadInputTokens +
    reserve.outputTokens
  );
}

/**
 * Whether a session may open one more provider call: its stored spend with
 * every unreleased reserve added, the new one's included, is still under
 * both limits. An unmetered session's reserves cost nothing but still count
 * their tokens.
 *
 * A call on a model nothing prices has no amount, and the session's stored
 * cost holds none of it. Its usage is counted here at the dearest rates
 * `rates` gives (budgetCostOfUnknown): the session's settled calls marked
 * unknown, priced now from their tokens, and each held reserve for such a
 * model. An unmetered session's calls are not of unknown price: its
 * connection declared them free.
 *
 * A refusal names the limit: `unknown_price_tokens` (a name older rows keep)
 * when the session would be under its limits without those estimates and is
 * not with them, else `spend`.
 */
export function admitsReservations(
  budget: SessionBudget,
  rates: BudgetRates,
): (held: HeldSpend) => true | SessionRefusedLimit {
  return (held) => {
    let costUsd = held.costUsd;
    let estimatedUsd = budgetCostOfUnknown(held.unknownPriceUsage, rates);
    let providerTokens = held.providerTokens;
    for (const reserve of held.reserves) {
      providerTokens += reservationTokens(reserve);
      if (held.unmetered) continue;
      const priced = reservationBudget(reserve, () => rates);
      costUsd += priced.costUsd - priced.estimatedUsd;
      estimatedUsd += priced.estimatedUsd;
    }
    if (!budgetExceeded({ costUsd: costUsd + estimatedUsd, providerTokens }, budget)) {
      return true;
    }
    return estimatedUsd > 0 && !budgetExceeded({ costUsd, providerTokens }, budget)
      ? "unknown_price_tokens"
      : "spend";
  };
}
