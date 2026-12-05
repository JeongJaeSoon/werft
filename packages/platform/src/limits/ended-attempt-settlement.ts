import type { ProviderUsage } from "./model-prices.ts";

/**
 * What a call of an ended attempt that no report settled is charged, from the
 * reserve its open held. The proxy saw no answer for it: a call whose answer
 * began is reported when it ends, even cut short. The reserve counts each
 * byte of the request as an input token; about four bytes make one, so a
 * quarter of them, rounded up. No output: none reached the proxy.
 */
export function endedAttemptSettlement(reserve: ProviderUsage): ProviderUsage {
  return {
    ...reserve,
    inputTokens: Math.ceil(reserve.inputTokens / 4),
    outputTokens: 0,
    estimated: true,
  };
}
