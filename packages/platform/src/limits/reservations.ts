import type { SessionRefusedLimit } from "@werft-ai/contracts";
import { budgetExceeded, type SessionBudget } from "./installation-limits.ts";
import {
  type PriceSource,
  type ProviderUsage,
  priceProviderUsage,
} from "./model-prices.ts";
import type { HeldSpend } from "./ports/provider-exchange-ledger.ts";

/**
 * A reserve priced as the dearest way the request's own tokens can be charged
 * for the model it names: every prompt token written to the longest-lived
 * cache, which the table charges at each model's highest write multiple. It
 * is an estimate, not a ceiling on the settlement: a dearer model answering
 * or a fee the request did not announce (a web search) settles above it.
 * `pricedBy` is what prices the model the request asked for; one nothing
 * prices reserves no amount.
 */
export function priceReservation(reserve: ProviderUsage): {
  costUsd: number;
  pricedBy: PriceSource;
} {
  const prompt = reserve.inputTokens + reserve.cacheCreationInputTokens;
  return priceProviderUsage({
    ...reserve,
    inputTokens: 0,
    cacheCreationInputTokens: prompt,
    cacheCreation1hInputTokens: prompt,
  });
}

export function reservationCostUsd(reserve: ProviderUsage): number {
  return priceReservation(reserve).costUsd;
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
 * A metered session never calls a model nothing prices: such a call would
 * have no amount for the cost limit to count. It is refused when a held
 * reserve, the new one's included, names such a model, and from the first
 * settled call marked as of unknown price (an answer that named one) on,
 * whatever the next call names. An unmetered session's calls are not of
 * unknown price: its connection declared them free.
 *
 * A refusal names why: `unknown_price_tokens` (the name older rows keep)
 * for a model of unknown price, whatever the spend is, as raising a limit
 * would not let it through; else `spend`.
 */
export function admitsReservations(
  budget: SessionBudget,
): (held: HeldSpend) => true | SessionRefusedLimit {
  return (held) => {
    let costUsd = held.costUsd;
    let providerTokens = held.providerTokens;
    let unknownPrice = held.unknownPriceTokens > 0;
    for (const reserve of held.reserves) {
      if (!held.unmetered) {
        const priced = priceReservation(reserve);
        costUsd += priced.costUsd;
        if (priced.pricedBy === "unknown") unknownPrice = true;
      }
      providerTokens += reservationTokens(reserve);
    }
    if (unknownPrice && !held.unmetered) return "unknown_price_tokens";
    return budgetExceeded({ costUsd, providerTokens }, budget) ? "spend" : true;
  };
}
