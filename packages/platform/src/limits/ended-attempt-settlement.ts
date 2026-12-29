import type { ProviderUsage } from "./model-prices.ts";

/**
 * What a call the proxy saw no answer for is charged, from the reserve its
 * open held: one cut off before its answer began, settled when the proxy
 * says so, or one of an ended attempt that no report or cut settled. A call
 * whose answer began is reported when it ends, even cut short. The reserve counts each
 * byte of the request as an input token; about four bytes make one, so a
 * quarter of them, rounded up. Its images and PDFs, which the proxy counts as
 * tokens and holds as cache writes, stay whole. No output: none reached the
 * proxy.
 */
export function endedAttemptSettlement(reserve: ProviderUsage): ProviderUsage {
  return {
    ...reserve,
    inputTokens: Math.ceil(reserve.inputTokens / 4),
    outputTokens: 0,
    estimated: true,
  };
}
