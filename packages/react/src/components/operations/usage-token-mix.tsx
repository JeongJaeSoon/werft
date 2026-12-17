import type { UsageBreakdownResponse } from "@werft-ai/contracts";
import {
  cn,
  GridTable,
  GridTableCell,
  GridTableRow,
  StatValue,
} from "@werft-ai/ui";
import type { JSX } from "react";

import type { UsageTokenMixMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import { UsageMeter } from "./usage-meter.tsx";
import { cacheHitRate } from "./usage-totals.tsx";
import { useOperationsMessages } from "./use-messages.ts";

const KINDS = [
  ["cacheRead", "cache_read_input_tokens"],
  ["input", "input_tokens"],
  ["cacheWrite", "cache_creation_input_tokens"],
  ["output", "output_tokens"],
] as const;

const TYPICAL_TOTAL_TOKENS = 38_160_000;

/**
 * Whole percents of the parts' sum that add up to exactly 100: each rounded
 * down, then the largest remainders, earlier parts first on a tie, take the
 * points left. All zero when the sum is.
 */
export function wholePercents(parts: readonly number[]): number[] {
  const sum = parts.reduce((total, n) => total + n, 0);
  if (sum <= 0) return parts.map(() => 0);
  const exact = parts.map((n) => (100 * n) / sum);
  const shares = exact.map(Math.floor);
  let left = 100 - shares.reduce((total, n) => total + n, 0);
  const byRemainder = exact
    .map((x, i) => ({ i, rest: x - Math.floor(x) }))
    .sort((a, b) => b.rest - a.rest);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    shares[i] = (shares[i] ?? 0) + 1;
    left -= 1;
  }
  return shares;
}

export interface UsageTokenMixProps {
  /** GET /v1/usage/breakdown `totals`; undefined while they are read. */
  readonly totals: UsageBreakdownResponse["totals"] | undefined;
  readonly messages?: Partial<UsageTokenMixMessages> | undefined;
}

/**
 * The period's tokens split four ways, cache reads, input, cache writes and
 * output, under the cache hit rate and the input to output ratio; the cache
 * writes' 5-minute and 1-hour parts nested under them, as shares of the
 * writes alone.
 */
export function UsageTokenMix({
  totals,
  messages: override,
}: UsageTokenMixProps): JSX.Element {
  const { messages, format, unknownPrice } = useOperationsMessages(
    "usageTokenMix",
    override,
  );
  const hitLabel = useOperationsMessages("usageTotals", undefined).messages
    .cacheHit;
  const loading = totals === undefined;
  const total = totals?.token_count ?? 0;
  // An API from before the field answers without it.
  const unknownTokens = totals?.unknown_price?.token_count ?? 0;
  const amounts = KINDS.map(([, column]) => totals?.[column] ?? 0);
  const shares = wholePercents(amounts);
  // Bars share one scale, the four kinds' sum, nested rows' too.
  const scale = amounts.reduce((sum, n) => sum + n, 0) || 1;
  const writes = totals?.cache_creation_input_tokens ?? 0;
  // An API from before the 1-hour part answers without it: no nested rows.
  const hour = totals?.cache_creation_1h_input_tokens;
  const parts =
    hour === undefined || writes === 0
      ? []
      : ([
          ["write5m", writes - Math.min(hour, writes)],
          ["write1h", Math.min(hour, writes)],
        ] as const);
  const partShares = wholePercents(parts.map(([, n]) => n));
  const hit = totals ? cacheHitRate(totals) : null;
  const output = totals?.output_tokens ?? 0;
  const row = (
    key: string,
    label: string,
    meterLabel: string,
    n: number,
    share: string,
    nested = false,
  ) => (
    <GridTableRow key={key}>
      <GridTableCell className={cn(nested && "ps-4 text-subtle-foreground")}>
        {label}
      </GridTableCell>
      <GridTableCell>
        <UsageMeter
          value={loading ? undefined : n}
          max={scale}
          label={messages.share(meterLabel)}
          // The share as written, a nested row's of its own kind: a phone
          // hides that column.
          aria-valuetext={share}
        />
      </GridTableCell>
      <GridTableCell
        className={cn("tabular-nums", nested && "text-subtle-foreground")}
      >
        <Value loading={loading}>{format.tokens(n)}</Value>
      </GridTableCell>
      <GridTableCell
        hideNarrow
        // Its kind's name too, in the smaller size: a 1440 card stays one line.
        className={cn(
          "text-subtle-foreground tabular-nums",
          nested && "text-caption",
        )}
      >
        <Value loading={loading} width="2rem">
          {share}
        </Value>
      </GridTableCell>
    </GridTableRow>
  );
  return (
    <UsageCard
      card="tokenMix"
      title={messages.title}
      description={
        totals ? (
          unknownTokens === 0 ? (
            messages.description(format.tokens(total))
          ) : (
            <>
              <span className="block">
                {messages.description(format.tokens(total))}
              </span>
              <span className="block">
                {unknownPrice.pricedTokens(
                  format.tokens(Math.max(0, total - unknownTokens)),
                )}
              </span>
              <span className="block">
                {unknownPrice.unknownTokens(format.tokens(unknownTokens))}
              </span>
            </>
          )
        ) : (
          <span aria-hidden="true" className="invisible">
            {messages.description(format.tokens(TYPICAL_TOTAL_TOKENS))}
          </span>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-1 px-4">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <StatValue className="text-title">
            <Value loading={loading} width="4rem">
              {hit === null ? "—" : format.percent(hit, 1)}
            </Value>
          </StatValue>
          <span className="text-caption text-subtle-foreground">
            {hitLabel}
          </span>
        </div>
        {loading || output > 0 ? (
          <p className="m-0 text-caption text-subtle-foreground leading-4">
            <Value loading={loading} width="8rem">
              {messages.ioRatio(
                ((totals?.input_tokens ?? 0) / (output || 1)).toFixed(1),
              )}
            </Value>
          </p>
        ) : null}
      </div>
      <GridTable
        aria-label={messages.title}
        columns="minmax(0,max-content) minmax(48px,1fr) max-content max-content"
        narrowAt={400}
        narrowColumns="minmax(0,max-content) minmax(40px,1fr) max-content"
        align={["start", "start", "end", "end"]}
      >
        {KINDS.flatMap(([kind, column], i) => [
          row(
            column,
            messages[kind],
            messages[kind],
            amounts[i] ?? 0,
            `${shares[i] ?? 0}%`,
          ),
          ...(kind === "cacheWrite"
            ? parts.map(([part, n], j) =>
                row(
                  part,
                  messages.of(messages[part]),
                  messages[part],
                  n,
                  messages.ofKind(messages.cacheWrite, `${partShares[j]}%`),
                  true,
                ),
              )
            : []),
        ])}
      </GridTable>
    </UsageCard>
  );
}
