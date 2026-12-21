import type {
  ModelRateBook,
  PriceSource,
  ProviderUsage,
} from "./model-prices.ts";
import { priceReservation, reservationTokens } from "./reservations.ts";

/**
 * What a metered call may use at most: its request's bytes read as input
 * tokens, as the proxy's open estimates them, and its output cap. Unknown
 * speed and region price as the dearest. A model nothing prices reserves no
 * amount, only its tokens (`pricedBy` says so). `rates` are the operator's
 * on the call's connection.
 */
export function meteredCallReserve(
  call: {
    model: string;
    maxTokens: number;
    maxRequestBytes: number;
  },
  rates?: ModelRateBook,
): {
  costUsd: number;
  tokens: number;
  pricedBy: PriceSource;
  ratesSetAt?: string;
} {
  const usage = meteredCallUsage(call);
  const priced = priceReservation(usage, rates);
  return {
    costUsd: priced.costUsd,
    tokens: reservationTokens(usage),
    pricedBy: priced.pricedBy,
    ...(priced.ratesSetAt === undefined
      ? {}
      : { ratesSetAt: priced.ratesSetAt }),
  };
}

/** The usage meteredCallReserve holds: the request's bytes as input tokens. */
export function meteredCallUsage(call: {
  model: string;
  maxTokens: number;
  maxRequestBytes: number;
}): ProviderUsage {
  return {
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
}
