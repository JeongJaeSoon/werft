import {
  type BarChartSeries,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableNarrowOnly,
  GridTableRow,
  SegmentedControl,
  SegmentedControlItem,
} from "@werft-ai/ui";
import { ChevronDown, type LucideIcon, Table } from "lucide-react";
import { type JSX, useId, useState } from "react";

import { useWerft } from "../../provider.tsx";
import {
  USAGE_COST_TREND_MESSAGES,
  type UsageCostTrendMessages,
} from "./usage-cost-trend-messages.ts";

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
      size="sm"
      // Room for the last one's 44px beside what follows.
      className="max-md:me-1"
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
  readonly total: number;
  /** Some of its cost has not been reported. */
  readonly partial: boolean;
  /** The buckets put together in it, oldest first: what it opens to. */
  readonly inside?:
    | readonly Pick<CostTrendRow, "key" | "label" | "total">[]
    | undefined;
}

/**
 * The buckets newest first: when, the total, then each name. A narrow card
 * keeps when and the total, and a row opens to the buckets put together in
 * it, or to its names and values.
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
      // A phone scrolls the page alone, not a box in it.
      className="min-w-0 px-4 md:max-h-65 md:overflow-y-auto md:overscroll-y-contain focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2"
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
  const opensTo = row.inside
    ? row.inside
        .map(({ key, label, total }) => ({
          id: key,
          name: label,
          value: total,
        }))
        .reverse()
    : columns.map(({ id, name }, index) => ({
        id,
        name,
        value: values[index] ?? 0,
      }));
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
            {opensTo.map(({ id, name, value }) => (
              <span key={id} className="contents">
                <span className="truncate">{name}</span>
                <span className="text-end tabular-nums">{usd(value)}</span>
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
