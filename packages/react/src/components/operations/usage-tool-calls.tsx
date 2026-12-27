import type { UsageToolsResponse } from "@werft-ai/contracts";
import {
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { ChartColumn } from "lucide-react";
import { type JSX, useState } from "react";

import { useWerft } from "../../provider.tsx";
import { type ChartOrTable, ChartTableSwitch } from "./cost-table.tsx";
import type { UsageToolCallsMessages } from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import {
  groupRows,
  hatchNote,
  sessionMeasure,
  UsageBars,
  type UsageRow,
} from "./usage-bars.tsx";
import { UsageCard } from "./usage-card.tsx";
import { USAGE_COST_TREND_MESSAGES } from "./usage-cost-trend-messages.ts";
import { hourLabel, monthDay } from "./usage-trend.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Day = NonNullable<UsageToolsResponse["per_day"]>[number];
type Hour = NonNullable<UsageToolsResponse["per_hour"]>[number];

// A BarChart's height with its x labels. The table's box (max-h-55.5) is this
// plus the figure's line, so switching views keeps the card's height.
const CHART_HEIGHT = "calc(var(--spacing) * 45.5)";

// GET /v1/usage/series?bucket=auto answers a period of up to 31 days a day
// at a time, and a longer one in weeks.
const DAILY_DAYS = 31;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function callsRow(
  key: string,
  label: string,
  { calls, failed }: { readonly calls: number; readonly failed: number },
  open: boolean,
): UsageRow {
  return {
    key,
    label,
    tick: label,
    from: label,
    to: label,
    days: 1,
    sessions: 0,
    parts: [failed],
    rest: calls - failed,
    total: calls,
    open,
    short: false,
    unreported: false,
  };
}

/**
 * The period's calls grouped as bucket=auto groups a series, `parts` holding
 * the failures: each hour when hours came, each day up to 31 days, past that
 * weeks counted back from the last day, so the first week may be shorter.
 * Oldest first.
 */
export function toolCallRows(
  perDay: readonly Day[],
  perHour?: readonly Hour[] | undefined,
  refreshedAt?: string | undefined,
): { readonly unit: "hour" | "day" | "week"; readonly rows: UsageRow[] } {
  // An API from before the time leaves every bucket closed.
  const read = Date.parse(refreshedAt ?? "");
  if (perHour) {
    return {
      unit: "hour",
      rows: perHour.map((hour) =>
        callsRow(
          hour.since,
          hourLabel(hour.since),
          hour,
          Date.parse(hour.since) + HOUR_MS > read,
        ),
      ),
    };
  }
  const days = perDay.map((day) =>
    callsRow(
      day.date,
      monthDay(day.date),
      day,
      Date.parse(day.date) + DAY_MS > read,
    ),
  );
  // A count of dates is the period's length only because the tabs' periods
  // start and end at UTC midnight.
  return days.length > DAILY_DAYS
    ? { unit: "week", rows: groupRows(days, 7) }
    : { unit: "day", rows: days };
}

export interface UsageToolCallsCardProps {
  /** GET /v1/usage/tools `per_day`, oldest first; undefined while read. */
  readonly perDay: readonly Day[] | undefined;
  /** The same answer's `per_hour`, drawn in place of the days when it came. */
  readonly perHour?: readonly Hour[] | undefined;
  /** The same answer's `refreshed_at`: a bucket not over by then is hatched. */
  readonly refreshedAt?: string | undefined;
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
  refreshedAt,
  messages: override,
}: UsageToolCallsCardProps): JSX.Element {
  const { locale } = useWerft();
  const { messages, format } = useOperationsMessages(
    "usageToolCalls",
    override,
  );
  const [view, setView] = useState<ChartOrTable>("chart");
  const days = perDay ?? [];
  const { unit, rows } = toolCallRows(days, perHour, refreshedAt);
  const week = unit === "week";
  const failedOf = (row: UsageRow) => row.parts[0] ?? 0;
  const calls = rows.reduce((sum, row) => sum + row.total, 0);
  const failed = rows.reduce((sum, row) => sum + failedOf(row), 0);
  const label = perHour
    ? messages.chartHours(perHour.length)
    : messages.chart(days.length, week);
  return (
    <UsageCard
      card="toolCalls"
      title={messages.title}
      note={
        view === "chart"
          ? hatchNote(rows, USAGE_COST_TREND_MESSAGES[locale])
          : undefined
      }
      views={
        <ChartTableSwitch
          view={view}
          onViewChange={setView}
          icon={ChartColumn}
        />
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
            <UsageBars
              dated
              rows={rows}
              unit={unit}
              label={label}
              measure={{
                ...sessionMeasure(format),
                text: (value) => messages.called(format.count(value)),
              }}
              detail={(row) => messages.failed(format.count(failedOf(row)))}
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
            {[...rows].reverse().map((row) => (
              <GridTableRow key={row.key}>
                <GridTableCell className="tabular-nums">
                  {row.label}
                </GridTableCell>
                {week ? (
                  <GridTableCell className="tabular-nums">
                    {messages.dayCount(row.days)}
                  </GridTableCell>
                ) : null}
                <GridTableCell className="tabular-nums">
                  {format.count(row.total)}
                </GridTableCell>
              </GridTableRow>
            ))}
          </GridTable>
        </section>
      )}
    </UsageCard>
  );
}
