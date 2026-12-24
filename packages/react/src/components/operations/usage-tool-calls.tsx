import type { UsageToolsResponse } from "@werft-ai/contracts";
import {
  BarChart,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  niceMax,
  SegmentedControl,
  SegmentedControlItem,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { ChartColumn, Table } from "lucide-react";
import { type JSX, useState } from "react";

import type { UsageToolCallsMessages } from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import { hourLabel, monthDay } from "./usage-trend.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Day = NonNullable<UsageToolsResponse["per_day"]>[number];
type Hour = NonNullable<UsageToolsResponse["per_hour"]>[number];

export type UsageToolCallsView = "chart" | "table";

// A BarChart's height with its x labels. The table's box (max-h-55.5) is this
// plus the figure's line, so switching views keeps the card's height.
const CHART_HEIGHT = "calc(var(--spacing) * 45.5)";

// GET /v1/usage/series?bucket=auto answers a period of up to 31 days a day
// at a time, and a longer one in weeks.
const DAILY_DAYS = 31;

export interface ToolCallsBucket {
  /** The bucket's first and last UTC date. */
  readonly first: string;
  readonly last: string;
  readonly days: number;
  readonly calls: number;
  readonly failed: number;
}

/**
 * The period's days grouped as bucket=auto groups a series: each day up to
 * 31 days, past that weeks counted back from the last day, so the first
 * week may be shorter. Oldest first.
 */
export function toolCallBuckets(perDay: readonly Day[]): {
  readonly week: boolean;
  readonly buckets: readonly ToolCallsBucket[];
} {
  // A count of dates is the period's length only because the tabs' periods
  // start and end at UTC midnight.
  const week = perDay.length > DAILY_DAYS;
  const size = week ? 7 : 1;
  const buckets: ToolCallsBucket[] = [];
  perDay.forEach((day, index) => {
    const open = buckets.at(-1);
    if (open === undefined || (perDay.length - index) % size === 0) {
      buckets.push({
        first: day.date,
        last: day.date,
        days: 1,
        calls: day.calls,
        failed: day.failed,
      });
      return;
    }
    buckets[buckets.length - 1] = {
      first: open.first,
      last: day.date,
      days: open.days + 1,
      calls: open.calls + day.calls,
      failed: open.failed + day.failed,
    };
  });
  return { week, buckets };
}

/** A day, or a week's first and last day so a short first week reads short. */
const bucketLabel = (bucket: ToolCallsBucket) =>
  bucket.days === 1
    ? monthDay(bucket.first)
    : `${monthDay(bucket.first)}–${monthDay(bucket.last)}`;

export interface UsageToolCallsCardProps {
  /** GET /v1/usage/tools `per_day`, oldest first; undefined while read. */
  readonly perDay: readonly Day[] | undefined;
  /** The same answer's `per_hour`, drawn in place of the days when it came. */
  readonly perHour?: readonly Hour[] | undefined;
  readonly messages?: Partial<UsageToolCallsMessages> | undefined;
}

/**
 * Every tool's calls over the period: the calls and failures above a bar a
 * day (an hour over 24 hours, a week past 31 days), or the same buckets in a
 * table, newest first.
 */
export function UsageToolCallsCard({
  perDay,
  perHour,
  messages: override,
}: UsageToolCallsCardProps): JSX.Element {
  const { messages, format } = useOperationsMessages(
    "usageToolCalls",
    override,
  );
  const [view, setView] = useState<UsageToolCallsView>("chart");
  const days = perDay ?? [];
  const { week, buckets } = perHour
    ? {
        week: false,
        buckets: perHour.map(({ since, ...counts }) => ({
          first: since,
          last: since,
          days: 1,
          ...counts,
        })),
      }
    : toolCallBuckets(days);
  const calls = buckets.reduce((sum, bucket) => sum + bucket.calls, 0);
  const failed = buckets.reduce((sum, bucket) => sum + bucket.failed, 0);
  const byFirst = new Map(buckets.map((bucket) => [bucket.first, bucket]));
  const labelOf = (first: string) => {
    if (perHour) return hourLabel(first);
    const bucket = byFirst.get(first);
    return bucket ? bucketLabel(bucket) : monthDay(first);
  };
  const label = perHour
    ? messages.chartHours(perHour.length)
    : messages.chart(days.length, week);
  return (
    <UsageCard
      card="toolCalls"
      title={messages.title}
      views={
        <SegmentedControl
          aria-label={messages.view}
          value={view}
          onValueChange={(next) => setView(next as UsageToolCallsView)}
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
      {view === "chart" ? (
        <div className="flex min-w-0 flex-col gap-3 px-4">
          <div
            data-slot="tool-calls-figure"
            className="flex min-w-0 flex-wrap items-baseline gap-x-2"
          >
            <StatValue className="text-title">
              <Value loading={perDay === undefined}>
                {format.count(calls)}
              </Value>
            </StatValue>
            {perDay === undefined ? null : (
              <Text as="span" variant="meta" className="whitespace-nowrap">
                {messages.failed(format.count(failed))}
              </Text>
            )}
          </div>
          {perDay === undefined ? (
            <Box chart height={CHART_HEIGHT} />
          ) : (
            <BarChart
              label={label}
              data={buckets.map((bucket) => ({
                x: bucket.first,
                y: bucket.calls,
              }))}
              // A quarter of the top is a whole number of calls.
              yMax={
                Math.ceil(niceMax(buckets.map((bucket) => bucket.calls)) / 4) *
                4
              }
              formatX={labelOf}
              formatY={format.count}
              formatTip={(d) =>
                messages.tip(
                  labelOf(d.x),
                  format.count(d.y),
                  format.count(byFirst.get(d.x)?.failed ?? 0),
                )
              }
            />
          )}
        </div>
      ) : (
        <section
          aria-label={label}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box takes focus so a keyboard can scroll it
          tabIndex={0}
          className="max-h-55.5 min-w-0 overflow-y-auto overscroll-y-contain px-4 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2"
        >
          <GridTable
            aria-label={label}
            aria-busy={perDay === undefined || undefined}
            columns={
              // A week's two dates take what the figures leave, on one line at 390.
              week
                ? "minmax(0,1fr) max-content max-content"
                : "minmax(0,1fr) minmax(0,1fr)"
            }
            align={week ? ["start", "end", "end"] : ["start", "end"]}
          >
            <GridTableHeader className="sticky top-0 z-10">
              <GridTableColumnHeader>
                {perHour ? messages.hour : week ? messages.week : messages.day}
              </GridTableColumnHeader>
              {week ? (
                <GridTableColumnHeader>{messages.days}</GridTableColumnHeader>
              ) : null}
              <GridTableColumnHeader>{messages.calls}</GridTableColumnHeader>
            </GridTableHeader>
            {[...buckets].reverse().map((bucket) => (
              <GridTableRow key={bucket.first}>
                <GridTableCell className="tabular-nums">
                  {labelOf(bucket.first)}
                </GridTableCell>
                {week ? (
                  <GridTableCell className="tabular-nums">
                    {messages.dayCount(bucket.days)}
                  </GridTableCell>
                ) : null}
                <GridTableCell className="tabular-nums">
                  {format.count(bucket.calls)}
                </GridTableCell>
              </GridTableRow>
            ))}
          </GridTable>
        </section>
      )}
    </UsageCard>
  );
}
