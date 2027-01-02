import type {
  UsageBreakdownResponse,
  UsageSeriesResponse,
} from "@werft-ai/contracts";
import {
  Card,
  cn,
  OPENS_ROW,
  RowLink,
  Sparkline,
  StatText,
  StatValue,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import type { JSX, ReactElement, ReactNode } from "react";

import { useWerft } from "../../provider.tsx";
import type { UsageTotalsMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { USAGE_COST_TREND_MESSAGES } from "./usage-cost-trend-messages.ts";
import type { UsageDetailKind } from "./usage-details.tsx";
import { tokensNote, totalsOf } from "./usage-kpis.tsx";
import { UsageMeter } from "./usage-meter.tsx";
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

export interface UsageFiguresProps {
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
  /** The tokens and the cache hits as links to the calls they are of. */
  readonly callsLink?: ((children: ReactNode) => ReactElement) | undefined;
  /** Opens a measure's details; without it the cards open nothing. */
  readonly onDetails?: ((kind: UsageDetailKind) => void) | undefined;
  readonly messages?: Partial<UsageTotalsMessages> | undefined;
}

/**
 * One figure: its label, the figure with a small chart beside it, and what
 * is counted. One that opens something opens as a whole.
 */
export function UsageFigure({
  label,
  value,
  chart,
  note,
  more,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly chart?: ReactNode;
  readonly note?: ReactNode;
  readonly more?: ReactElement | undefined;
}): JSX.Element {
  return (
    <Card
      data-slot="stat-card"
      className={cn("min-w-0 gap-1 py-3", more && OPENS_ROW)}
    >
      <span className="flex min-w-0 items-start justify-between gap-2 text-description text-muted-foreground leading-5">
        <span className="min-w-0 break-keep [overflow-wrap:anywhere]">
          {label}
        </span>
        {more ? (
          // Named by what its figure is.
          <RowLink className="flex h-5 min-w-max flex-1 cursor-pointer items-center justify-end gap-1 border-0 bg-transparent p-0 text-description text-link no-underline">
            {more}
          </RowLink>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center justify-between gap-3">
        <StatValue className="min-w-0 whitespace-nowrap">{value}</StatValue>
        {chart ? (
          <span className="block w-22 min-w-0 max-md:hidden">{chart}</span>
        ) : null}
      </span>
      {/* Its line is kept while the note is read. */}
      <span className="min-h-5 text-description text-subtle-foreground leading-5">
        {note}
      </span>
    </Card>
  );
}

/** A row of figures: two to a line on a phone, where a last odd one fills its line. */
export const FIGURE_GRID = {
  3: "grid grid-cols-2 gap-4 @3xl/figures:grid-cols-3 @max-3xl/figures:*:last:odd:col-span-2",
  4: "grid grid-cols-2 gap-4 md:gap-x-(--werft-column-gap) @4xl/figures:grid-cols-4",
  5: "grid grid-cols-2 gap-4 md:gap-x-(--werft-column-gap) @3xl/figures:grid-cols-5 @max-3xl/figures:*:last:odd:col-span-2",
} as const;

/** The period's sessions, run time, tokens and cache use, a card each. */
export function UsageFigures({
  buckets,
  unknownPrice,
  mix,
  callsLink,
  onDetails,
  messages: override,
}: UsageFiguresProps): JSX.Element {
  const { locale } = useWerft();
  const { messages, format } = useOperationsMessages("usageTotals", override);
  const { messages: kpis, unknownPrice: unpriced } = useOperationsMessages(
    "usageKpis",
    undefined,
  );
  const { messages: trend } = useOperationsMessages("usageTrend", undefined);
  const { messages: head } = useOperationsMessages("head", undefined);
  const { details } = USAGE_COST_TREND_MESSAGES[locale];
  const totals = buckets === undefined ? undefined : totalsOf(buckets);
  const figure = (width: string, text: string | undefined) => (
    <Value loading={text === undefined} width={width}>
      {text === undefined ? null : <StatText>{text}</StatText>}
    </Value>
  );
  const hit = mix ? cacheHitRate(mix) : null;
  const opens = (kind: UsageDetailKind, label: string) =>
    onDetails ? (
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => onDetails(kind)}
      >
        <span className="sr-only">{label} </span>
        {details}
      </button>
    ) : undefined;
  const calls = (label: string) =>
    callsLink?.(
      <>
        <span className="sr-only">{label} </span>
        <span className="max-md:sr-only">{head.tab.calls}</span>
        <ChevronRight aria-hidden="true" className="size-4 flex-none" />
      </>,
    );
  return (
    <section
      aria-label={messages.title}
      data-card="totals"
      className="@container/figures min-w-0"
    >
      <div className={FIGURE_GRID[4]}>
        <UsageFigure
          label={trend.sessions}
          value={figure("5ch", totals && format.count(totals.session_count))}
          chart={
            buckets && buckets.length > 1 ? (
              <Sparkline
                className="h-7"
                label={trend.sessions}
                aria-hidden="true"
                values={buckets.map((bucket) => bucket.session_count)}
              />
            ) : null
          }
          note={messages.sessionsNote}
          more={opens("sessions", trend.sessions)}
        />
        <UsageFigure
          label={trend.runTime}
          value={figure("9ch", totals && format.duration(totals.run_seconds))}
          note={messages.runTimeNote}
          more={opens("runTime", trend.runTime)}
        />
        <UsageFigure
          label={kpis.tokens}
          value={figure("5ch", totals && format.tokens(totals.token_count))}
          note={tokensNote(totals, {
            messages: { ...kpis, tokensNote: messages.tokensNote },
            format,
            unpriced,
            unknownPrice,
          })}
          more={calls(kpis.tokens)}
        />
        <UsageFigure
          label={messages.cacheHit}
          value={figure(
            "5ch",
            mix === undefined
              ? undefined
              : hit === null
                ? "—"
                : format.percent(hit, 1),
          )}
          chart={
            hit === null ? null : (
              <UsageMeter value={hit} max={1} label={messages.cacheHit} />
            )
          }
          note={messages.cacheHitNote}
          more={calls(messages.cacheHit)}
        />
      </div>
      <output className="sr-only">
        {totals === undefined ? kpis.loading : ""}
      </output>
    </section>
  );
}
