import type { UsageToolsResponse } from "@werft-ai/contracts";
import { StatValue, Text } from "@werft-ai/ui";
import type { JSX } from "react";

import { useWerft } from "../../provider.tsx";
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

// A tall chart's plot, its labels and the room over them.
const CHART_HEIGHT = "calc(var(--spacing) * 63)";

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
    unknown: { parts: [], rest: 0, total: 0 },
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
 * day (an hour over 24 hours, a week past 31 days).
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
  const days = perDay ?? [];
  const { unit, rows } = toolCallRows(days, perHour, refreshedAt);
  const failedOf = (row: UsageRow) => row.parts[0] ?? 0;
  const calls = rows.reduce((sum, row) => sum + row.total, 0);
  const failed = rows.reduce((sum, row) => sum + failedOf(row), 0);
  const label = perHour
    ? messages.chartHours(perHour.length)
    : messages.chart(days.length, unit === "week");
  return (
    <UsageCard
      card="toolCalls"
      title={messages.title}
      note={hatchNote(rows, USAGE_COST_TREND_MESSAGES[locale])}
    >
      <div className="flex min-w-0 flex-col gap-3 px-4">
        <div
          data-slot="tool-calls-figure"
          className="flex min-w-0 flex-wrap items-center gap-x-3"
        >
          <StatValue className="text-total">
            <Value loading={perDay === undefined}>{format.count(calls)}</Value>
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
            tall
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
    </UsageCard>
  );
}
