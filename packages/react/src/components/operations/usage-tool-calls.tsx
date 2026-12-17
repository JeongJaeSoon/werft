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
import { useOperationsMessages } from "./use-messages.ts";

type Day = NonNullable<UsageToolsResponse["per_day"]>[number];

export type UsageToolCallsView = "chart" | "table";

// A BarChart's height with its x labels. The table's box (13.75rem) is this
// plus the figure's line, so switching views keeps the card's height.
const CHART_HEIGHT = "11.25rem";

const monthDay = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

export interface UsageToolCallsCardProps {
  /** GET /v1/usage/tools `per_day`, oldest first; undefined while read. */
  readonly perDay: readonly Day[] | undefined;
  readonly messages?: Partial<UsageToolCallsMessages> | undefined;
}

/**
 * Every tool's calls over the period: the calls and failures above a bar a
 * day, or the same days in a table, newest first.
 */
export function UsageToolCallsCard({
  perDay,
  messages: override,
}: UsageToolCallsCardProps): JSX.Element {
  const { messages, format } = useOperationsMessages(
    "usageToolCalls",
    override,
  );
  const [view, setView] = useState<UsageToolCallsView>("chart");
  const days = perDay ?? [];
  const calls = days.reduce((sum, day) => sum + day.calls, 0);
  const failed = days.reduce((sum, day) => sum + day.failed, 0);
  const byDate = new Map(days.map((day) => [day.date, day]));
  const label = messages.chart(days.length);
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
              <Value loading={perDay === undefined} width="5rem">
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
              data={days.map((day) => ({ x: day.date, y: day.calls }))}
              // A quarter of the top is a whole number of calls.
              yMax={Math.ceil(niceMax(days.map((day) => day.calls)) / 4) * 4}
              formatX={monthDay}
              formatY={format.count}
              formatTip={(d) =>
                messages.tip(
                  monthDay(d.x),
                  format.count(d.y),
                  format.count(byDate.get(d.x)?.failed ?? 0),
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
          className="max-h-[13.75rem] min-w-0 overflow-y-auto overscroll-y-contain px-4 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2"
        >
          <GridTable
            aria-label={label}
            aria-busy={perDay === undefined || undefined}
            columns="minmax(0,1fr) minmax(0,1fr)"
            align={["start", "end"]}
          >
            <GridTableHeader className="sticky top-0 z-10">
              <GridTableColumnHeader>{messages.day}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.calls}</GridTableColumnHeader>
            </GridTableHeader>
            {[...days].reverse().map((day) => (
              <GridTableRow key={day.date}>
                <GridTableCell className="tabular-nums">
                  {monthDay(day.date)}
                </GridTableCell>
                <GridTableCell className="tabular-nums">
                  {format.count(day.calls)}
                </GridTableCell>
              </GridTableRow>
            ))}
          </GridTable>
        </section>
      )}
    </UsageCard>
  );
}
