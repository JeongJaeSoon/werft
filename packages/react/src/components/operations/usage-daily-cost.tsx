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
  GridTableRow,
  SegmentedControl,
  SegmentedControlItem,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { ChartColumn, ChevronDown, Table } from "lucide-react";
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

const BAR_CHART_HEIGHT_WITH_X_LABELS = "11.25rem";
const DESIGN_Y_STEP_USD = 20;
const Y_STEPS = 4;
// Between the 0.002 and 0.01 steps yStep gives.
const SUB_CENT_STEP = 0.005;
// 1 or 2 × 10^n: every tick is distinct in its own precision, and a sub-cent
// tick is one significant digit that fits the axis column.
const yStep = (max: number) => {
  const want = max / Y_STEPS;
  const unit = 10 ** Math.floor(Math.log10(want));
  return (want <= unit ? 1 : want <= 2 * unit ? 2 : 10) * unit;
};
// A tooltip line keeps to the chart's width on a phone.
const TIP_NAME_MAX = 24;
const clip = (name: string) =>
  name.length > TIP_NAME_MAX ? `${name.slice(0, TIP_NAME_MAX - 1)}…` : name;

const SERIES: readonly BarChartSeries[] = [1, 2, 3, 4];

/** A part of every bar: a top name, in its hue, or the rest. */
interface CostColumn {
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
  const [view, setView] = useState<"chart" | "table">("chart");
  const rows = series ? costTrendRows(series) : [];
  const tops = series?.top ?? [];
  const restSum = rows.reduce((sum, row) => sum + row.rest, 0);
  // One name and nothing past it (a filter left one): the single series'
  // colour, its name still in the legend.
  const single = tops.length === 1 && restSum === 0;
  const withRest = restSum > 0 || tops.length === 0;
  const columns: CostColumn[] = [
    ...tops.map((top, index) => ({
      id: top.key ?? "none",
      name: nameOf(top, messages),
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
  const designSteps = max >= DESIGN_Y_STEP_USD;
  const step = designSteps || max === 0 ? undefined : yStep(max);
  const subCent = step !== undefined && step < SUB_CENT_STEP;
  const yMax = designSteps
    ? Math.ceil(max / DESIGN_Y_STEP_USD) * DESIGN_Y_STEP_USD
    : step === undefined
      ? undefined
      : Y_STEPS * step;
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
        <SegmentedControl
          aria-label={messages.view}
          value={view}
          onValueChange={(next) => setView(next as "chart" | "table")}
        >
          {(
            [
              ["chart", messages.chartView, ChartColumn],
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
              <Value loading={series === undefined} width="5rem">
                {format.usd(sessions + conversations)}
              </Value>
            </StatValue>
            {series === undefined ? null : (
              <Text as="span" variant="meta" className="whitespace-nowrap">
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
                ...(single
                  ? { partial: row.partial }
                  : { segments: segments(row) }),
              }))}
              {...(yMax === undefined ? {} : { yMax })}
              formatX={(x) => byKey.get(x)?.label ?? x}
              formatY={(y) =>
                designSteps
                  ? `$${Math.round(y).toLocaleString("en-US")}`
                  : subCent
                    ? `$${Number(y.toPrecision(1))}`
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
              items={
                single
                  ? columns.map((column) => ({ label: column.name }))
                  : columns.map((column) => ({
                      label: column.name,
                      series: column.series,
                    }))
              }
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
function CostTable({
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
        <span className="truncate [@container(width<480px)]:hidden">
          {when}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
          className="hidden min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-start text-inherit focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 [@container(width<480px)]:flex"
        >
          <span className="min-w-0 truncate">{when}</span>
          <ChevronDown
            aria-hidden="true"
            className={
              open ? "size-4 flex-none rotate-180" : "size-4 flex-none"
            }
          />
        </button>
        <div
          id={listId}
          data-slot="cost-trend-names"
          hidden={!open}
          className="grid-cols-[minmax(0,1fr)_max-content] gap-x-3 text-caption text-muted-foreground leading-5 [@container(width>=480px)]:hidden [&:not([hidden])]:grid"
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
