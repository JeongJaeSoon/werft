import type { UsageSeriesResponse } from "@werft-ai/contracts";
import type { ReactNode } from "react";

import type {
  OperationsFormat,
  UnknownPriceMessages,
  UsageKpisMessages,
} from "./messages.ts";

type Bucket = UsageSeriesResponse["buckets"][number];

export interface UsageTotals {
  readonly session_count: number;
  readonly run_seconds: number;
  /** The sessions' and the conversation calls' together. */
  readonly cost_usd: number;
  readonly session_cost_usd: number;
  readonly token_count: number;
}

/** A day's whole spend: its sessions' and its conversation calls'. */
export function spentOn(bucket: Bucket): number {
  return Number(bucket.cost_usd) + Number(bucket.conversation_cost_usd);
}

export function totalsOf(buckets: readonly Bucket[]): UsageTotals {
  return {
    session_count: buckets.reduce((sum, b) => sum + b.session_count, 0),
    run_seconds: buckets.reduce((sum, b) => sum + b.run_seconds, 0),
    cost_usd: buckets.reduce((sum, b) => sum + spentOn(b), 0),
    session_cost_usd: buckets.reduce((sum, b) => sum + Number(b.cost_usd), 0),
    token_count: buckets.reduce((sum, b) => sum + b.token_count, 0),
  };
}

interface Notes {
  readonly messages: UsageKpisMessages & { readonly tokensNote: string };
  readonly format: OperationsFormat;
  readonly unpriced: UnknownPriceMessages;
  readonly unknownPrice: UsageSeriesResponse["unknown_price"] | undefined;
}

/**
 * The calls the cost leaves out for want of a price, or null when none. Beside
 * a `known` amount they come on top of it; alone there is nothing to add to.
 */
export function unknownPriceNote({
  messages,
  format,
  unknownPrice,
  known,
}: Notes & { readonly known: boolean }): ReactNode {
  if (unknownPrice === undefined || unknownPrice.call_count === 0) return null;
  return (
    <span className="block">
      {known ? "+ " : null}
      {messages.costUnknown(
        format.count(unknownPrice.call_count),
        format.tokens(unknownPrice.token_count),
      )}
    </span>
  );
}

/** "All calls' tokens", and the priced and unpriced parts when some are not. */
export function tokensNote(
  totals: UsageTotals | undefined,
  { messages, format, unpriced, unknownPrice }: Notes,
): ReactNode {
  const unknownTokens = unknownPrice?.token_count ?? 0;
  if (totals === undefined || unknownTokens === 0) return messages.tokensNote;
  return (
    <>
      <span className="block">{messages.tokensNote}</span>
      <span className="block">
        {unpriced.pricedTokens(
          format.tokens(Math.max(0, totals.token_count - unknownTokens)),
        )}
      </span>
      <span className="block">
        {unpriced.unknownTokens(format.tokens(unknownTokens))}
      </span>
    </>
  );
}
