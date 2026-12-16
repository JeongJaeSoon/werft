import type {
  UsageBreakdownResponse,
  UsageSeriesResponse,
} from "@werft-ai/contracts";
import { Card, StatValue } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { UsageTotalsMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import {
  tokensNote,
  totalsOf,
  type UsageTotals,
  unknownPriceNote,
} from "./usage-kpis.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Mix = Pick<
  UsageBreakdownResponse["totals"],
  "input_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens"
>;

/**
 * The share of input the cache served: reads over every input token, the
 * reads, the fresh input and the cache writes. Null when nothing was input.
 */
export function cacheHitRate(mix: Mix): number | null {
  const read = mix.cache_read_input_tokens;
  const all = read + mix.input_tokens + mix.cache_creation_input_tokens;
  return all === 0 ? null : read / all;
}

export interface UsageTotalsCardProps {
  /** GET /v1/usage/series `buckets` of the period; undefined while read. */
  readonly buckets:
    | readonly UsageSeriesResponse["buckets"][number][]
    | undefined;
  /** GET /v1/usage/series `unknown_price` of the same answer. */
  readonly unknownPrice?: UsageSeriesResponse["unknown_price"] | undefined;
  /**
   * GET /v1/usage/breakdown `totals` for the cache hit rate; undefined while
   * read, null when they could not be.
   */
  readonly mix: Mix | null | undefined;
  readonly messages?: Partial<UsageTotalsMessages> | undefined;
}

function Tile({
  label,
  value,
  note,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly note: ReactNode;
}) {
  return (
    <Card
      data-slot="stat-card"
      variant="inset"
      className="min-w-0 gap-1 border-0"
    >
      <span className="text-caption text-muted-foreground leading-4">
        {label}
      </span>
      <StatValue className="truncate text-title">{value}</StatValue>
      <span className="text-caption text-subtle-foreground leading-4">
        {note}
      </span>
    </Card>
  );
}

/** The period's cost, sessions, run time, tokens, cost per session and cache hits. */
export function UsageTotalsCard({
  buckets,
  unknownPrice,
  mix,
  messages: override,
}: UsageTotalsCardProps): JSX.Element {
  const { messages, format } = useOperationsMessages("usageTotals", override);
  const kpis = useOperationsMessages("usageKpis", undefined);
  const notes = {
    messages: kpis.messages,
    format,
    unpriced: kpis.unknownPrice,
    unknownPrice,
  };
  const totals = buckets === undefined ? undefined : totalsOf(buckets);
  const unknownCalls = unknownPrice?.call_count ?? 0;
  // Nothing priced: a $0.00 would read as free.
  const usd = (amount: number) =>
    amount === 0 && unknownCalls > 0
      ? kpis.unknownPrice.noAmount
      : format.usd(amount);
  const value = (width: string, text: (t: UsageTotals) => ReactNode) => (
    <Value loading={totals === undefined} width={width}>
      {totals ? text(totals) : null}
    </Value>
  );
  const hit = mix ? cacheHitRate(mix) : null;
  return (
    <UsageCard card="totals" title={messages.title}>
      {/* Two a row in its grid cell; all six in one row across a whole one. */}
      <div className="@container px-4">
        <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-6">
          <Tile
            label={kpis.messages.cost}
            value={value("5rem", (t) => usd(t.cost_usd))}
            // The split is card 8's and the unreported days are card 1's
            // hatching; what stays is what the figure leaves out.
            note={
              <>
                <span className="block">{kpis.messages.estimated}</span>
                {unknownPriceNote(notes)}
              </>
            }
          />
          <Tile
            label={kpis.messages.sessions}
            value={value("3rem", (t) => format.count(t.session_count))}
            note={kpis.messages.sessionsNote}
          />
          <Tile
            label={kpis.messages.runTime}
            value={value("6rem", (t) => format.duration(t.run_seconds))}
            note={messages.runTimeNote}
          />
          <Tile
            label={kpis.messages.tokens}
            value={value("4rem", (t) => format.tokens(t.token_count))}
            note={tokensNote(totals, notes)}
          />
          <Tile
            label={messages.perSession}
            value={value("4rem", (t) =>
              t.session_count === 0
                ? "—"
                : usd(t.session_cost_usd / t.session_count),
            )}
            note={messages.perSessionNote}
          />
          <Tile
            label={messages.cacheHit}
            value={
              <Value loading={mix === undefined} width="4rem">
                {hit === null ? "—" : format.percent(hit, 1)}
              </Value>
            }
            note={messages.cacheHitNote}
          />
        </div>
      </div>
      <output className="sr-only">
        {totals === undefined ? kpis.messages.loading : ""}
      </output>
    </UsageCard>
  );
}
