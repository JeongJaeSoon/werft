import type { PriceSource, ProviderUsage } from "./model-prices.ts";
import { priceReservation, reservationTokens } from "./reservations.ts";

/**
 * What a metered call may use at most: its request's bytes read as input
 * tokens, as the proxy's open estimates them, and its output cap. Unknown
 * speed and region price as the dearest. A model nothing prices reserves no
 * amount, only its tokens (`pricedBy` says so).
 */
export function meteredCallReserve(call: {
  model: string;
  maxTokens: number;
  maxRequestBytes: number;
}): { costUsd: number; tokens: number; pricedBy: PriceSource } {
  const usage: ProviderUsage = {
    model: call.model,
    inputTokens: call.maxRequestBytes,
    outputTokens: call.maxTokens,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "unknown",
    inferenceGeo: "unknown",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: true,
  };
  const priced = priceReservation(usage);
  return {
    costUsd: priced.costUsd,
    tokens: reservationTokens(usage),
    pricedBy: priced.pricedBy,
  };
}
