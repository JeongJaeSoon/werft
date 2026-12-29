import type { SessionRefusedLimit } from "@werft-ai/contracts";
import { microsOf } from "./budget-accounts.ts";
import { budgetExceeded, type SessionBudget } from "./installation-limits.ts";
import {
  chargedOn,
  type ModelRateBook,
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
 * prices reserves no amount. The proxy counts a request's bytes, its images
 * and PDFs apart, as its prompt tokens, which overstates them, so an estimate
 * past the longest prompt the model's rates cover (an older Claude card's
 * 200,000 tokens, an OpenAI card's own limit) is priced at that longest
 * prompt: the request is not refused for its size, and its settlement, which
 * reports the tokens used, is marked if they were past the card too. `rates`
 * are the operator's on the call's connection.
 */
export function priceReservation(
  reserve: ProviderUsage,
  rates?: ModelRateBook,
): {
  costUsd: number;
  pricedBy: PriceSource;
  ratesSetAt?: string;
} {
  const at = (prompt: number) =>
    priceProviderUsage(
      {
        ...reserve,
        inputTokens: 0,
        cacheCreationInputTokens: prompt,
        cacheCreation1hInputTokens: prompt,
      },
      rates,
    );
  const prompt = reserve.inputTokens + reserve.cacheCreationInputTokens;
  const priced = at(prompt);
  if (priced.pricedBy !== "unknown" || at(0).pricedBy === "unknown") {
    return priced;
  }
  // Rates cover every prompt up to a length and none past it.
  let covered = 0;
  let past = prompt;
  while (past - covered > 1) {
    const mid = Math.floor((covered + past) / 2);
    if (at(mid).pricedBy === "unknown") past = mid;
    else covered = mid;
  }
  return at(covered);
}

export function reservationCostUsd(
  reserve: ProviderUsage,
  rates?: ModelRateBook,
): number {
  return priceReservation(reserve, rates).costUsd;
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
 * their tokens. The cost is also judged in whole micro-USD, the ledger's
 * scale, as the account's is (admitsBudgetReserve): a sum that reaches the
 * limit there is refused even where float addition leaves it just under.
 *
 * A session never calls a model nothing prices on a public endpoint: such a
 * call would have no amount for the cost limit to count. It is refused when
 * a held reserve, the new one's included, names such a model, and from the
 * first settled call marked as of unknown price (an answer that named one)
 * on, whatever the next call names. On a connection that declared its calls
 * free, or inside the operator's network, no call is of unknown price: one
 * nothing prices costs nothing there (chargedOn).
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
    let unknownPrice =
      held.unknownPriceCalls > 0 &&
      !held.unmetered &&
      held.network === "public";
    for (const reserve of held.reserves) {
      const priced = chargedOn(priceReservation(reserve, held.rates), {
        unmetered: reserve.unmetered ?? held.unmetered,
        network: held.network,
      });
      costUsd += priced.costUsd;
      if (priced.pricedBy === "unknown") unknownPrice = true;
      providerTokens += reservationTokens(reserve);
    }
    if (unknownPrice) return "unknown_price_tokens";
    // The sum is rounded once, not each reserve as the account's ledger
    // stores them: reserves under half a micro-USD each would round to
    // nothing and pass a limit they reach together.
    if (microsOf(costUsd) >= microsOf(budget.costUsd)) return "spend";
    return budgetExceeded({ costUsd, providerTokens }, budget) ? "spend" : true;
  };
}
