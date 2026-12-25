import type {
  UsageBreakdownResponse,
  UsageSeriesResponse,
} from "@werft-ai/contracts";
import { Card, cn, OPENS_ROW, RowLink, StatValue } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { Fragment, type JSX, type ReactElement, type ReactNode } from "react";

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
  /** The tokens and the cache hits as links to the calls they are of. */
  readonly callsLink?: ((children: ReactNode) => ReactElement) | undefined;
  readonly messages?: Partial<UsageTotalsMessages> | undefined;
}

// Past this many characters ($1,000,000.00 and up) a figure is wider than a
// tile and wraps after a thousands comma, never inside a group of digits; a
// shorter one keeps its line, into the padding if it must.
const LONG_FIGURE = 12;

const breakAtCommas = (figure: string): ReactNode =>
  figure.split(",").map((part, index) =>
    index === 0 ? (
      part
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the groups of one figure, in order
      <Fragment key={index}>
        ,<wbr />
        {part}
      </Fragment>
    ),
  );

/**
 * The mockup's .stat: label, figure and note one line each, so a tile is as
 * tall in every language. A one-line text ends in "…" with the whole in its
 * title; a note of several lines (the prices not known) keeps them all. One
 * with a `link` opens as a whole and says so with an arrow after its label.
 */
function Tile({
  label,
  value,
  long = false,
  note,
  link,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly long?: boolean | undefined;
  readonly note: ReactNode;
  readonly link?: UsageTotalsCardProps["callsLink"];
}) {
  const line = typeof note === "string";
  return (
    <Card
      data-slot="stat-card"
      variant="inset"
      className={cn(
        "min-w-0 gap-1 border-0 bg-surface-sunken p-4 max-md:p-3",
        link && OPENS_ROW,
      )}
    >
      <span className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground leading-4">
        <span title={label} className="truncate">
          {label}
        </span>
        {link ? (
          <ChevronRight
            aria-hidden="true"
            strokeWidth={1.5}
            className="size-3.5 flex-none"
          />
        ) : null}
      </span>
      <StatValue
        className={cn("text-title", long ? undefined : "whitespace-nowrap")}
      >
        {link ? (
          // Named by what its figure is, not by the figure alone.
          <RowLink>
            {link(
              <>
                <span className="sr-only">{label} </span>
                {value}
              </>,
            )}
          </RowLink>
        ) : (
          value
        )}
      </StatValue>
      <span
        title={line ? note : undefined}
        className={cn(
          "text-caption text-subtle-foreground leading-4",
          line && "truncate",
        )}
      >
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
  callsLink,
  messages: override,
}: UsageTotalsCardProps): JSX.Element {
  const { messages, format } = useOperationsMessages("usageTotals", override);
  const kpis = useOperationsMessages("usageKpis", undefined);
  const notes = {
    messages: { ...kpis.messages, tokensNote: messages.tokensNote },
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
  const figure = (width: string, text: (t: UsageTotals) => string) => {
    const shown = totals ? text(totals) : null;
    const long = (shown?.length ?? 0) > LONG_FIGURE;
    return {
      value: (
        <Value loading={totals === undefined} width={width}>
          {long && shown ? breakAtCommas(shown) : shown}
        </Value>
      ),
      long,
    };
  };
  const hit = mix ? cacheHitRate(mix) : null;
  const unpriced = unknownPriceNote(notes);
  return (
    <UsageCard card="totals" title={messages.title}>
      {/* Two a row in its grid cell; all six in one row across a whole one. */}
      <div className="@container px-4">
        <div className="grid grid-cols-2 gap-3 max-md:gap-2 @3xl:grid-cols-6">
          <Tile
            label={messages.cost}
            {...figure("9ch", (t) => usd(t.cost_usd))}
            // The split is card 8's and the unreported days are card 1's
            // hatching; what stays is what the figure leaves out.
            note={
              unpriced ? (
                <>
                  <span className="block">{messages.estimated}</span>
                  {unpriced}
                </>
              ) : (
                messages.estimated
              )
            }
          />
          <Tile
            label={kpis.messages.sessions}
            {...figure("5ch", (t) => format.count(t.session_count))}
            note={messages.sessionsNote}
          />
          <Tile
            label={kpis.messages.runTime}
            {...figure("11ch", (t) => format.duration(t.run_seconds))}
            note={messages.runTimeNote}
          />
          <Tile
            label={messages.perSession}
            {...figure("7ch", (t) =>
              t.session_count === 0
                ? "—"
                : usd(t.session_cost_usd / t.session_count),
            )}
            note={messages.perSessionNote}
          />
          <Tile
            label={kpis.messages.tokens}
            {...figure("7ch", (t) => format.tokens(t.token_count))}
            note={tokensNote(totals, notes)}
            link={callsLink}
          />
          <Tile
            label={messages.cacheHit}
            value={
              <Value loading={mix === undefined} width="7ch">
                {hit === null ? "—" : format.percent(hit, 1)}
              </Value>
            }
            note={messages.cacheHitNote}
            link={callsLink}
          />
        </div>
      </div>
      <output className="sr-only">
        {totals === undefined ? kpis.messages.loading : ""}
      </output>
    </UsageCard>
  );
}
