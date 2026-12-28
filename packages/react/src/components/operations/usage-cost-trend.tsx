import type { UsageSeriesResponse } from "@werft-ai/contracts";
import {
  type BarChartSeries,
  Button,
  cn,
  PHONE_QUERY,
  SERIES_FILL,
  StatValue,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { ChartColumn } from "lucide-react";
import { type JSX, type ReactNode, useState } from "react";

import { useWerft } from "../../provider.tsx";
import {
  type ChartOrTable,
  ChartTableSwitch,
  type CostColumn,
  CostTable,
} from "./cost-table.tsx";
import { Box, Value } from "./placeholders.tsx";
import {
  averageOf,
  costMeasure,
  groupRows,
  hatchNote,
  pickIn,
  pickOf,
  pieceSize,
  USAGE_SERIES,
  UsageBars,
  type UsageRow,
  usageCosts,
  usageRows,
} from "./usage-bars.tsx";
import { UsageCard } from "./usage-card.tsx";
import {
  USAGE_COST_TREND_MESSAGES,
  type UsageCostTrendMessages,
} from "./usage-cost-trend-messages.ts";
import type { UsageSplit } from "./usage-filters.tsx";
import { unknownPriceNote } from "./usage-kpis.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Top = NonNullable<UsageSeriesResponse["top"]>[number];

// A tall chart's plot, its labels and the room over them.
const CHART_HEIGHT = "calc(var(--spacing) * 63)";

const PRESSED =
  "cursor-pointer border-solid bg-transparent text-foreground hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus-ring";
const CHIP =
  "inline-flex h-8 min-w-0 max-w-60 items-center gap-2 rounded-control border border-border px-3 text-description aria-pressed:border-link aria-pressed:bg-sidebar-selected aria-pressed:text-sidebar-selected-text";
const LINE =
  "flex min-h-11 items-center gap-3 border-0 border-border border-t px-4 text-control aria-pressed:bg-sidebar-selected";

function nameOf(top: Top, messages: UsageCostTrendMessages): string {
  if (top.kind === "none") return messages.noName;
  if (top.kind === "deleted") return top.label ?? messages.deletedAgent;
  return top.label ?? top.key ?? messages.noName;
}

export interface CostName extends CostColumn {
  readonly amount: number;
}

/** The split's names in a chart's order, then the rest, with their amounts. */
export function costNames(
  series: UsageSeriesResponse,
  rows: readonly UsageRow[],
  messages: UsageCostTrendMessages,
  hiddenAgent: string,
  restCount?: number,
): CostName[] {
  const tops = series.top ?? [];
  const rest = rows.reduce((sum, row) => sum + row.rest, 0);
  return [
    ...tops.map((top, index) => ({
      id: top.key ?? top.kind,
      name: top.kind === "hidden" ? hiddenAgent : nameOf(top, messages),
      series: USAGE_SERIES[index] ?? ("rest" as const),
      amount: rows.reduce((sum, row) => sum + (row.parts[index] ?? 0), 0),
    })),
    ...(rest > 0 || tops.length === 0
      ? [
          {
            id: "rest",
            name: messages.rest(restCount),
            series: "rest" as const,
            amount: rest,
          },
        ]
      : []),
  ];
}

/** A name's hue beside it. */
export function Swatch({
  series,
}: {
  readonly series: BarChartSeries;
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cn("size-2.5 flex-none rounded-xs", SERIES_FILL[series])}
    />
  );
}

export interface UsageCostTrendProps {
  /** GET /v1/usage/series?bucket=auto&by&top=5; undefined while read. */
  readonly series: UsageSeriesResponse | undefined;
  readonly split: UsageSplit;
  /** How many names the rest holds; undefined when not known. */
  readonly restCount?: number | undefined;
  /** The period picked: 1 is the last 24 hours. */
  readonly days: number;
  /** Opens the period's details; no button without it. */
  readonly onDetails?: (() => void) | undefined;
  /** Opens the details at the pressed bar, as `UsageDetails` takes it. */
  readonly onPick?: ((pick: string) => void) | undefined;
  /** Over the buckets' table: every name with its sessions and tokens. */
  readonly names?: ReactNode;
  /** In place of the figure and chart when the series failed. */
  readonly error?: ReactNode;
  readonly messages?: Partial<UsageCostTrendMessages> | undefined;
}

/**
 * The period's cost in the buckets the API picked for it, each bar stacked
 * by the split's five largest names and a grey rest on top, so a bar is the
 * bucket's whole cost; or the same buckets in a table, newest first. A press
 * on a name brings its part out.
 */
export function UsageCostTrend({
  series,
  split,
  restCount,
  days,
  onDetails,
  onPick,
  names,
  error,
  messages: override,
}: UsageCostTrendProps): JSX.Element {
  const { locale } = useWerft();
  const messages = { ...USAGE_COST_TREND_MESSAGES[locale], ...override };
  const {
    format,
    messages: kpis,
    unknownPrice: unpriced,
  } = useOperationsMessages("usageKpis", undefined);
  const { messages: filters } = useOperationsMessages(
    "usageFilters",
    undefined,
  );
  const { messages: table } = useOperationsMessages(
    "usageCostTable",
    undefined,
  );
  const phone = useMediaQuery(PHONE_QUERY, false);
  const [view, setView] = useState<ChartOrTable>("chart");
  const [pick, setPick] = useState<string>();
  const rows = series ? usageRows(series) : [];
  const columns = series
    ? costNames(series, rows, messages, table.hiddenAgent, restCount)
    : [];
  // A pick the period or the split no longer has is no pick.
  const picked = columns.find((column) => column.id === pick);
  const withRest = columns.at(-1)?.id === "rest";
  const chart = view === "chart";
  const unit = series?.bucket ?? "day";
  // A phone's table puts together what its chart does; a week stays a week.
  const pieces = phone && unit !== "week" ? pieceSize(unit, rows.length) : 1;
  const costs = usageCosts(series);
  // Nothing priced: a $0.00 would read as free.
  const usd = (amount: number) =>
    amount === 0 && (series?.unknown_price.call_count ?? 0) > 0
      ? unpriced.noAmount
      : format.usd(amount);
  const average = averageOf(rows, unit, costs.total);
  const averageText = `${messages.average[unit]} ${format.usd(average)}`;
  const label = messages.chart(
    filters.splits[split],
    days === 1 ? messages.hours24 : filters.days(days),
  );
  const press = (id: string | undefined) => ({
    type: "button" as const,
    "aria-pressed": picked?.id === id,
    onClick: () => setPick(picked?.id === id ? undefined : id),
  });
  const hatch = chart ? hatchNote(rows, messages) : undefined;
  return (
    <UsageCard
      card="cost"
      title={`${messages.title} · ${filters.splits[split]}`}
      views={
        <span className="flex items-center gap-2">
          <ChartTableSwitch
            view={view}
            onViewChange={setView}
            icon={ChartColumn}
          />
          {onDetails ? (
            <Button
              variant="outline"
              size="sm"
              aria-haspopup="dialog"
              onClick={onDetails}
            >
              {messages.details}
            </Button>
          ) : null}
        </span>
      }
    >
      {error ? (
        <div className="px-4">{error}</div>
      ) : (
        <div
          data-slot="cost-trend-figure"
          className="flex min-w-0 items-center gap-x-3 px-4 max-md:flex-col max-md:items-start"
        >
          <StatValue className="text-total">
            <Value loading={series === undefined}>{usd(costs.total)}</Value>
          </StatValue>
          {series === undefined ? null : (
            <>
              <Text
                as="span"
                variant="meta"
                className="flex min-w-0 flex-col leading-5"
              >
                <span>
                  {[
                    kpis.estimated,
                    ...(costs.conversations > 0
                      ? [
                          kpis.costSplit(
                            format.usd(costs.sessions),
                            format.usd(costs.conversations),
                          ),
                        ]
                      : []),
                    ...(phone && chart ? [averageText] : []),
                  ].join(" · ")}
                </span>
                {costs.count > 0 ? (
                  <span>
                    {messages.perSession(usd(costs.sessions / costs.count))}
                    {costs.conversations > 0
                      ? ` (${messages.withoutTalk})`
                      : null}
                  </span>
                ) : null}
                {unknownPriceNote({
                  messages: { ...kpis, tokensNote: "" },
                  format,
                  unpriced,
                  unknownPrice: series.unknown_price,
                })}
              </Text>
              {phone || !chart ? null : (
                <Text
                  as="span"
                  variant="meta"
                  className="ml-auto flex flex-none items-center gap-2 self-end"
                >
                  <span
                    aria-hidden="true"
                    className="w-5 border-muted-foreground border-t border-dashed"
                  />
                  {averageText}
                </Text>
              )}
            </>
          )}
        </div>
      )}
      {error ? null : chart ? (
        <div className="flex min-w-0 flex-col gap-3 px-4 pt-1">
          {phone || columns.length < 2 ? null : (
            <fieldset
              aria-label={filters.splits[split]}
              className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
            >
              <button {...press(undefined)} className={cn(PRESSED, CHIP)}>
                {messages.all}
              </button>
              {columns.map((column) => (
                <button
                  key={column.id}
                  {...press(column.id)}
                  title={column.name}
                  className={cn(PRESSED, CHIP)}
                >
                  <Swatch series={column.series} />
                  <span className="truncate">{column.name}</span>
                  <span className="font-semibold tabular-nums">
                    {format.usd(column.amount)}
                  </span>
                </button>
              ))}
            </fieldset>
          )}
          {series === undefined ? (
            <Box chart height={CHART_HEIGHT} />
          ) : (
            <UsageBars
              tall
              rows={rows}
              unit={unit}
              label={label}
              measure={costMeasure(format.usd)}
              names={columns.map((column) => column.name)}
              picked={picked?.series}
              average={average}
              onPick={onPick}
            />
          )}
          {phone && columns.length > 1 ? (
            <fieldset
              aria-label={filters.splits[split]}
              className="-mx-4 my-0 flex min-w-0 flex-col border-0 p-0"
            >
              {columns.map((column) => (
                <button
                  key={column.id}
                  {...press(column.id)}
                  className={cn(PRESSED, LINE)}
                >
                  <Swatch series={column.series} />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {column.name}
                  </span>
                  <span className="font-semibold tabular-nums">
                    {format.usd(column.amount)}
                  </span>
                  <span className="w-10 text-right text-description text-muted-foreground tabular-nums">
                    {`${costs.total > 0 ? Math.round((column.amount / costs.total) * 100) : 0}%`}
                  </span>
                </button>
              ))}
            </fieldset>
          ) : null}
        </div>
      ) : (
        <>
          {names}
          <CostTable
            label={label}
            rows={groupRows(rows, pieces).map((row) => ({
              ...row,
              partial: row.unreported,
              inside:
                pieces > 1
                  ? pickIn(rows, pieces, pickOf(row, pieces))?.inside
                  : undefined,
            }))}
            columns={columns}
            valuesOf={(row) => [...row.parts, ...(withRest ? [row.rest] : [])]}
            week={unit === "week" || (unit === "day" && pieces > 1)}
            loading={series === undefined}
            messages={messages}
            usd={format.usd}
          />
        </>
      )}
      {error ? null : (
        <p className="m-0 px-4 text-description text-muted-foreground leading-5">
          {[
            ...(hatch ? [hatch] : []),
            ...(unit === "week" ? [messages.weekNote] : []),
            messages.note,
          ].join(" ")}
        </p>
      )}
    </UsageCard>
  );
}
