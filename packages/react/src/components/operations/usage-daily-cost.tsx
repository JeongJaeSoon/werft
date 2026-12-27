import type { UsageSeriesResponse } from "@werft-ai/contracts";
import {
  BarChart,
  BarChartLegend,
  type BarChartSegment,
  type BarChartSeries,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableNarrowOnly,
  GridTableRow,
  SegmentedControl,
  SegmentedControlItem,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { ChartColumn, ChevronDown, type LucideIcon, Table } from "lucide-react";
import { type JSX, type ReactNode, useId, useState } from "react";

import { useWerft } from "../../provider.tsx";
import { Box, Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import {
  USAGE_COST_TREND_MESSAGES,
  type UsageCostTrendMessages,
} from "./usage-cost-trend-messages.ts";
import type { UsageSplit } from "./usage-filters.tsx";
import { spentOn } from "./usage-kpis.tsx";
import { bucketLabel } from "./usage-trend.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Bucket = UsageSeriesResponse["buckets"][number];
type Top = NonNullable<UsageSeriesResponse["top"]>[number];

const BAR_CHART_HEIGHT_WITH_X_LABELS = "11.375rem";
const Y_INTERVALS_MAX = 5;
// 1, 2 or 5 × 10^n, the smallest step that needs at most five intervals, so
// the top is the peak rounded up to a whole step (a $25 peak ends at $25).
const yStep = (max: number) => {
  const base = 10 ** Math.floor(Math.log10(max / Y_INTERVALS_MAX));
  for (const factor of [1, 2, 5]) {
    const step = Math.round(factor * base * 1e9) / 1e9;
    if (max <= step * Y_INTERVALS_MAX + 1e-9) return step;
  }
  return 10 * base;
};
// A tooltip line keeps to the chart's width on a phone.
const TIP_NAME_MAX = 24;
const clip = (name: string) =>
  name.length > TIP_NAME_MAX ? `${name.slice(0, TIP_NAME_MAX - 1)}…` : name;

const SERIES: readonly BarChartSeries[] = [1, 2, 3, 4];

export type ChartOrTable = "chart" | "table";

/** Switches a card between its chart and the same figures in a table. */
export function ChartTableSwitch({
  view,
  onViewChange,
  icon,
}: {
  readonly view: ChartOrTable;
  readonly onViewChange: (view: ChartOrTable) => void;
  /** The kind of chart the card draws. */
  readonly icon: LucideIcon;
}): JSX.Element {
  const { locale } = useWerft();
  const messages = USAGE_COST_TREND_MESSAGES[locale];
  return (
    <SegmentedControl
      aria-label={messages.view}
      value={view}
      onValueChange={(next) => onViewChange(next as ChartOrTable)}
    >
      {(
        [
          ["chart", messages.chartView, icon],
          ["table", messages.tableView, Table],
        ] as const
      ).map(([value, name, Icon]) => (
        <SegmentedControlItem
          key={value}
          value={value}
          aria-label={name}
          title={name}
          className="px-2"
        >
          <Icon aria-hidden="true" />
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/** A part of every bar: a top name, in its hue, or the rest. */
export interface CostColumn {
  /** The top key, `none` for the null key, `rest` for the rest. */
  readonly id: string;
  readonly name: string;
  readonly series: BarChartSeries;
}

/** The parts of one bucket, the top names' in their order, then the rest. */
export interface CostTrendRow {
  readonly key: string;
  readonly label: string;
  readonly days: number;
  readonly parts: readonly number[];
  readonly rest: number;
  /** The bar's height: every part and the rest. */
  readonly total: number;
  readonly partial: boolean;
}

/**
 * Each bucket split into the period's top names and the rest, which the API
 * adds up to the bucket's sessions' and conversation calls' cost together.
 */
export function costTrendRows(series: UsageSeriesResponse): CostTrendRow[] {
  const names = series.top ?? [];
  return series.buckets.map((bucket: Bucket) => {
    const parts = names.map((_, index) =>
      Number(bucket.top?.[index]?.cost_usd ?? 0),
    );
    // Without names the whole bucket is one part, the rest.
    const rest = Number(
      bucket.rest_cost_usd ?? (names.length === 0 ? spentOn(bucket) : 0),
    );
    return {
      key: bucket.since ?? bucket.date,
      label: bucketLabel(bucket, series.bucket),
      days: bucket.days ?? 1,
      parts,
      rest,
      total: parts.reduce((sum, part) => sum + part, rest),
      partial: !(bucket.cost_complete && bucket.conversation_cost_complete),
    };
  });
}

function nameOf(top: Top, messages: UsageCostTrendMessages): string {
  if (top.kind === "none") return messages.noName;
  if (top.kind === "deleted") return top.label ?? messages.deletedAgent;
  return top.label ?? top.key ?? messages.noName;
}

export interface UsageCostTrendProps {
  /** GET /v1/usage/series?bucket=auto&by&top=4; undefined while read. */
  readonly series: UsageSeriesResponse | undefined;
  readonly split: UsageSplit;
  /** How many names the rest holds; undefined when not known. */
  readonly restCount?: number | undefined;
  /** The period picked: 1 is the last 24 hours. */
  readonly days: number;
  /** In place of the figure and chart when the series failed. */
  readonly error?: ReactNode;
  readonly messages?: Partial<UsageCostTrendMessages> | undefined;
}

/**
 * The period's cost in the buckets the API picked for it, each bar stacked
 * by the split's four largest names and a grey rest on top, so a bar is the
 * bucket's whole cost; or the same buckets in a table, newest first.
 */
export function UsageCostTrend({
  series,
  split,
  restCount,
  days,
  error,
  messages: override,
}: UsageCostTrendProps): JSX.Element {
  const { locale } = useWerft();
  const messages = { ...USAGE_COST_TREND_MESSAGES[locale], ...override };
  const { format, messages: kpis } = useOperationsMessages(
    "usageKpis",
    undefined,
  );
  const { messages: filters } = useOperationsMessages(
    "usageFilters",
    undefined,
  );
  const { messages: table } = useOperationsMessages(
    "usageCostTable",
    undefined,
  );
  const [view, setView] = useState<ChartOrTable>("chart");
  const rows = series ? costTrendRows(series) : [];
  const tops = series?.top ?? [];
  const restSum = rows.reduce((sum, row) => sum + row.rest, 0);
  // One name and nothing past it (a filter left one): series 1 like any
  // other name, but the tooltip lists no part under the total.
  const single = tops.length === 1 && restSum === 0;
  const withRest = restSum > 0 || tops.length === 0;
  const columns: CostColumn[] = [
    ...tops.map((top, index) => ({
      id: top.key ?? top.kind,
      name: top.kind === "hidden" ? table.hiddenAgent : nameOf(top, messages),
      series: SERIES[index] ?? ("rest" as const),
    })),
    ...(withRest
      ? [
          {
            id: "rest",
            name: messages.rest(restCount),
            series: "rest" as const,
          },
        ]
      : []),
  ];
  const valuesOf = (row: CostTrendRow) => [
    ...row.parts,
    ...(withRest ? [row.rest] : []),
  ];
  const period = days === 1 ? messages.hours24 : filters.days(days);
  const label = messages.chart(filters.splits[split], period);
  const sessions = (series?.buckets ?? []).reduce(
    (sum, b) => sum + Number(b.cost_usd),
    0,
  );
  const conversations = (series?.buckets ?? []).reduce(
    (sum, b) => sum + Number(b.conversation_cost_usd),
    0,
  );
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const max = Math.max(0, ...rows.map((row) => row.total));
  const step = max === 0 ? undefined : yStep(max);
  const intervals =
    step === undefined ? undefined : Math.ceil(max / step - 1e-9);
  const yMax =
    step === undefined || intervals === undefined
      ? undefined
      : intervals * step;
  // Below a cent a tick needs the decimals its step has.
  const stepDecimals =
    step === undefined ? 2 : Math.max(2, -Math.floor(Math.log10(step) + 1e-9));
  const tip = (row: CostTrendRow) =>
    [
      [
        row.label,
        `${messages.total} ${format.usd(row.total)}`,
        ...(row.partial ? [messages.partial] : []),
      ].join(" · "),
      ...(single
        ? []
        : columns.flatMap((column, index) => {
            const value = valuesOf(row)[index] ?? 0;
            return value > 0
              ? [`${clip(column.name)} ${format.usd(value)}`]
              : [];
          })),
    ].join("\n");
  const segments = (row: CostTrendRow): BarChartSegment[] => [
    ...row.parts.map((value, index) => ({
      value,
      series: SERIES[index] ?? "rest",
    })),
    { value: row.rest, series: "rest" },
  ];
  const week = series?.bucket === "week";
  return (
    <UsageCard
      card="cost"
      title={`${messages.title} · ${filters.splits[split]}`}
      views={
        <ChartTableSwitch
          view={view}
          onViewChange={setView}
          icon={ChartColumn}
        />
      }
    >
      {error ? (
        <div className="px-4">{error}</div>
      ) : view === "chart" ? (
        <div className="flex min-w-0 flex-col gap-3 px-4">
          <div
            data-slot="cost-trend-figure"
            className="flex min-w-0 flex-wrap items-baseline gap-x-2"
          >
            <StatValue className="text-title">
              <Value loading={series === undefined}>
                {format.usd(sessions + conversations)}
              </Value>
            </StatValue>
            {series === undefined ? null : (
              <Text as="span" variant="meta" className="md:whitespace-nowrap">
                {`${kpis.estimated} · ${kpis.costSplit(
                  format.usd(sessions),
                  format.usd(conversations),
                )}`}
              </Text>
            )}
          </div>
          {series === undefined ? (
            <Box chart height={BAR_CHART_HEIGHT_WITH_X_LABELS} />
          ) : (
            <BarChart
              label={label}
              data={rows.map((row) => ({
                x: row.key,
                y: row.total,
                partial: row.partial,
                segments: segments(row),
              }))}
              {...(yMax === undefined || intervals === undefined
                ? {}
                : { yMax, yIntervals: intervals })}
              formatX={(x) => byKey.get(x)?.label ?? x}
              formatY={(y) =>
                step !== undefined && step >= 1
                  ? `$${Math.round(y).toLocaleString("en-US")}`
                  : stepDecimals > 2
                    ? y === 0
                      ? "$0"
                      : `$${y.toFixed(stepDecimals)}`
                    : format.usd(y)
              }
              formatTip={(d) => {
                const row = byKey.get(d.x);
                return row ? tip(row) : d.x;
              }}
            />
          )}
          {series === undefined || columns.length === 0 ? null : (
            <BarChartLegend
              items={columns.map((column) => ({
                label: column.name,
                series: column.series,
              }))}
            />
          )}
        </div>
      ) : (
        <CostTable
          label={label}
          rows={rows}
          columns={columns}
          valuesOf={valuesOf}
          week={week}
          loading={series === undefined}
          messages={messages}
          usd={format.usd}
        />
      )}
      {error ? null : (
        <p className="m-0 px-4 text-caption text-subtle-foreground leading-4">
          {week ? `${messages.weekNote} ${messages.note}` : messages.note}
        </p>
      )}
    </UsageCard>
  );
}

/**
 * The buckets newest first: when, the total, then each name. A narrow card
 * keeps when and the total, and a row opens to its names and values.
 */
export function CostTable({
  label,
  rows,
  columns,
  valuesOf,
  week,
  loading,
  messages,
  usd,
}: {
  readonly label: string;
  readonly rows: readonly CostTrendRow[];
  readonly columns: readonly CostColumn[];
  readonly valuesOf: (row: CostTrendRow) => readonly number[];
  readonly week: boolean;
  readonly loading: boolean;
  readonly messages: UsageCostTrendMessages;
  readonly usd: (value: number) => string;
}): JSX.Element {
  return (
    <section
      aria-label={label}
      data-slot="cost-trend-table"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box takes focus so a keyboard can scroll it
      tabIndex={0}
      className="max-h-65 min-w-0 overflow-y-auto overscroll-y-contain px-4 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2"
    >
      <GridTable
        aria-label={label}
        aria-busy={loading || undefined}
        columns={`minmax(0,1.4fr) repeat(${columns.length + 1},minmax(0,1fr))`}
        narrowAt={480}
        narrowColumns="minmax(0,1fr) max-content"
        align={["start", ...columns.map(() => "end" as const), "end"]}
      >
        <GridTableHeader className="sticky top-0 z-10">
          <GridTableColumnHeader>{messages.when}</GridTableColumnHeader>
          <GridTableColumnHeader>{messages.total}</GridTableColumnHeader>
          {columns.map((column) => (
            <GridTableColumnHeader
              key={column.id}
              hideNarrow
              title={column.name}
            >
              <span className="truncate">{column.name}</span>
            </GridTableColumnHeader>
          ))}
        </GridTableHeader>
        {[...rows].reverse().map((row) => (
          <CostRow
            key={row.key}
            row={row}
            columns={columns}
            values={valuesOf(row)}
            week={week}
            messages={messages}
            usd={usd}
          />
        ))}
      </GridTable>
    </section>
  );
}

function CostRow({
  row,
  columns,
  values,
  week,
  messages,
  usd,
}: {
  readonly row: CostTrendRow;
  readonly columns: readonly CostColumn[];
  readonly values: readonly number[];
  readonly week: boolean;
  readonly messages: UsageCostTrendMessages;
  readonly usd: (value: number) => string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const when = (
    <>
      {row.label}
      {row.partial ? (
        <span className="text-subtle-foreground">
          {` · ${messages.notReported}`}
        </span>
      ) : null}
      {week ? (
        <span className="text-subtle-foreground">
          {` · ${messages.dayCount(row.days)}`}
        </span>
      ) : null}
    </>
  );
  return (
    <GridTableRow>
      <GridTableCell className="flex-col items-stretch gap-1 tabular-nums">
        <span className="relative flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate">{when}</span>
          <GridTableNarrowOnly className="flex-none">
            <button
              type="button"
              aria-label={row.label}
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen(!open)}
              className="inline-flex cursor-pointer border-0 after:absolute after:inset-0 bg-transparent p-0 text-inherit focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
            >
              <ChevronDown
                aria-hidden="true"
                className={
                  open ? "size-4 flex-none rotate-180" : "size-4 flex-none"
                }
              />
            </button>
          </GridTableNarrowOnly>
        </span>
        <GridTableNarrowOnly className="flex-col items-stretch">
          <div
            id={listId}
            data-slot="cost-trend-names"
            hidden={!open}
            className="grid-cols-[minmax(0,1fr)_max-content] gap-x-3 text-caption text-muted-foreground leading-5 [&:not([hidden])]:grid"
          >
            {columns.map((column, index) => (
              <span key={column.id} className="contents">
                <span className="truncate">{column.name}</span>
                <span className="text-end tabular-nums">
                  {usd(values[index] ?? 0)}
                </span>
              </span>
            ))}
          </div>
        </GridTableNarrowOnly>
      </GridTableCell>
      <GridTableCell>
        <span className="min-w-0 truncate" title={usd(row.total)}>
          {usd(row.total)}
        </span>
      </GridTableCell>
      {columns.map((column, index) => (
        <GridTableCell key={column.id} hideNarrow>
          <span className="min-w-0 truncate" title={usd(values[index] ?? 0)}>
            {usd(values[index] ?? 0)}
          </span>
        </GridTableCell>
      ))}
    </GridTableRow>
  );
}
