import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { Badge, Sparkline, StatCard } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type {
  OperationsFormat,
  UnknownPriceMessages,
  UsageKpisMessages,
} from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Bucket = UsageSeriesResponse["buckets"][number];

export interface UsageTotals {
  readonly session_count: number;
  readonly run_seconds: number;
  /** The sessions' and the conversation calls' together. */
  readonly cost_usd: number;
  readonly session_cost_usd: number;
  readonly conversation_cost_usd: number;
  readonly cost_complete: boolean;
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
    conversation_cost_usd: buckets.reduce(
      (sum, b) => sum + Number(b.conversation_cost_usd),
      0,
    ),
    cost_complete: buckets.every(
      (b) => b.cost_complete && b.conversation_cost_complete,
    ),
    token_count: buckets.reduce((sum, b) => sum + b.token_count, 0),
  };
}

interface Notes {
  readonly messages: UsageKpisMessages;
  readonly format: OperationsFormat;
  readonly unpriced: UnknownPriceMessages;
  readonly unknownPrice: UsageSeriesResponse["unknown_price"] | undefined;
}

/**
 * The cost's two parts, its calls of unknown price, and whether it is whole.
 * `lead` opens the first line, so a tile without a badge keeps its height.
 */
export function costNote(
  totals: UsageTotals | undefined,
  { messages, format, unpriced, unknownPrice }: Notes,
  lead?: string,
): ReactNode {
  const unknownCalls = unknownPrice?.call_count ?? 0;
  const unknown =
    unknownPrice === undefined || unknownCalls === 0 ? null : (
      <span className="block">
        {messages.costUnknown(
          format.count(unknownCalls),
          format.tokens(unknownPrice.token_count),
        )}
      </span>
    );
  if (totals === undefined)
    // Most periods hold a running turn; keeping its room stops the card
    // growing when the figures come.
    return (
      <>
        {lead === undefined ? null : <span className="block">{lead}</span>}
        <span aria-hidden="true" className="invisible">
          {messages.costIncomplete}
        </span>
      </>
    );
  const split =
    totals.conversation_cost_usd === 0
      ? null
      : messages.costSplit(
          totals.session_cost_usd === 0 && unknownCalls > 0
            ? unpriced.noAmount
            : format.usd(totals.session_cost_usd),
          format.usd(totals.conversation_cost_usd),
        );
  if (lead === undefined && split === null && unknown === null)
    return totals.cost_complete ? undefined : messages.costIncomplete;
  const first = [lead, split].filter((part) => part != null).join(" · ");
  return (
    <>
      {first === "" ? null : <span className="block">{first}</span>}
      {unknown}
      {totals.cost_complete ? null : (
        <span className="block">{messages.costIncomplete}</span>
      )}
    </>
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

export interface UsageKpisProps {
  /** GET /v1/usage/series `buckets` of the period; undefined while read. */
  readonly buckets: readonly Bucket[] | undefined;
  /** GET /v1/usage/series `unknown_price` of the same answer. */
  readonly unknownPrice?: UsageSeriesResponse["unknown_price"] | undefined;
  readonly messages?: Partial<UsageKpisMessages> | undefined;
}

/** Sessions, run time, cost and tokens of a period, each over its daily line. */
export function UsageKpis({
  buckets,
  unknownPrice,
  messages: override,
}: UsageKpisProps): JSX.Element {
  const {
    messages,
    format,
    unknownPrice: unpriced,
  } = useOperationsMessages("usageKpis", override);
  const totals = buckets === undefined ? undefined : totalsOf(buckets);
  const unknownCalls = unknownPrice?.call_count ?? 0;
  const notes = { messages, format, unpriced, unknownPrice };
  const loading = totals === undefined;
  const spark = (pick: (bucket: Bucket) => number, label: string) =>
    buckets === undefined ? (
      <Box height="2rem" />
    ) : (
      <Sparkline values={buckets.map(pick)} label={label} />
    );
  const value = (
    width: string | undefined,
    text: (t: UsageTotals) => ReactNode,
  ) => (
    <Value loading={loading} {...(width ? { width } : {})}>
      {totals ? text(totals) : null}
    </Value>
  );
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-4">
      <StatCard
        label={messages.sessions}
        value={value(undefined, (t) => format.count(t.session_count))}
        chart={spark((b) => b.session_count, messages.sessionsChart)}
        description={messages.sessionsNote}
      />
      <StatCard
        label={messages.runTime}
        value={value("6rem", (t) => format.duration(t.run_seconds))}
        chart={spark((b) => b.run_seconds, messages.runTimeChart)}
        description={messages.runTimeNote}
      />
      <StatCard
        label={messages.cost}
        badge={<Badge>{messages.estimated}</Badge>}
        // Nothing priced: a $0.00 here would read as free.
        value={value("5rem", (t) =>
          t.cost_usd === 0 && unknownCalls > 0
            ? unpriced.noAmount
            : format.usd(t.cost_usd),
        )}
        chart={spark(spentOn, messages.costChart)}
        description={costNote(totals, notes)}
      />
      <StatCard
        label={messages.tokens}
        value={value("4rem", (t) => format.tokens(t.token_count))}
        chart={spark((b) => b.token_count, messages.tokensChart)}
        description={tokensNote(totals, notes)}
      />
      {messages.loading ? (
        <output className="sr-only">{loading ? messages.loading : ""}</output>
      ) : null}
    </div>
  );
}
