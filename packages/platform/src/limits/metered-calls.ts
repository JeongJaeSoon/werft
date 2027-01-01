import { CONVERSATION_TOPIC_SESSION_MAX_BYTES } from "@werft-ai/contracts";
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

// What a conversation's turn may use at most. The engine's own request (its
// system prompt, with no tools) is about 16 KiB before the input. What its
// agent's instructions add is allowed as a runtime takes the turn
// (createTopicSessionChecks).
export const TURN_MAX_TOKENS = 4_096;
export const TURN_MAX_REQUEST_BYTES = CONVERSATION_TOPIC_SESSION_MAX_BYTES;

/**
 * What each model call of a turn on `model` reserves, so the most it can
 * cost; null when nothing prices the model. `rates` are the operator's on
 * the connection.
 */
export function turnCallUsdOf(
  model: string,
  rates?: ModelRateBook,
): number | null {
  const { costUsd, pricedBy } = meteredCallReserve(
    {
      model,
      maxTokens: TURN_MAX_TOKENS,
      maxRequestBytes: TURN_MAX_REQUEST_BYTES,
    },
    rates,
  );
  return pricedBy === "unknown" ? null : costUsd;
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
