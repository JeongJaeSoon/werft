import {
  BarChart,
  KeyValueList,
  Section,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type {
  ToolCallPick,
  ToolCallSort,
  ToolDetailMessages,
} from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { ToolCalls } from "./tool-calls.tsx";
import type { UsageTool, UsageToolCall } from "./tools.ts";
import { useOperationsMessages } from "./use-messages.ts";

/** The calls the panel lists; a host asks the API for this many. */
export const TOOL_DETAIL_CALLS = 20;
/** The days the chart draws, the period's last. */
export const TOOL_DETAIL_DAYS = 14;

const CHART_HEIGHT = "5.25rem";
const PICKS: readonly ToolCallPick[] = ["failed", "all"];
const SORTS: readonly ToolCallSort[] = ["recent", "slowest"];

const monthDay = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

export interface ToolDetailProps {
  /** The tool's `GET /v1/usage/tools` row. */
  readonly tool: UsageTool;
  /** `tool` is another period's while its own row is read: no figure shows. */
  readonly loading?: boolean | undefined;
  /** What the tool does, such as "셸 명령". It is not an API field. */
  readonly note?: string | undefined;
  /** `GET /v1/usage/tools/{name}/calls` `per_day`; undefined while it is read. */
  readonly perDay:
    | readonly { readonly date: string; readonly calls: number }[]
    | undefined;
  /** `GET /v1/usage/tools/{name}/calls` `calls`; undefined while it is read. */
  readonly calls: readonly UsageToolCall[] | undefined;
  readonly callPick: ToolCallPick;
  readonly onCallPickChange: (pick: ToolCallPick) => void;
  readonly callSort: ToolCallSort;
  readonly onCallSortChange: (sort: ToolCallSort) => void;
  /** Shown in place of the chart and the calls when they could not be read. */
  readonly error?: ReactNode | undefined;
  readonly messages?: Partial<ToolDetailMessages> | undefined;
}

/**
 * One tool in a side panel whose heading is the tool's name: its figures, its
 * calls per day, and the failed ones or all of them, each with its session.
 */
export function ToolDetail({
  tool,
  loading = false,
  note,
  perDay,
  calls,
  callPick,
  onCallPickChange,
  callSort,
  onCallSortChange,
  error,
  messages: override,
}: ToolDetailProps): JSX.Element {
  const { messages, format } = useOperationsMessages("toolDetail", override);
  const days = perDay?.slice(-TOOL_DETAIL_DAYS);
  const peak = days?.reduce(
    (a, b) => (b.calls > a.calls ? b : a),
    days[0] ?? { date: "", calls: 0 },
  );
  const total = days?.reduce((sum, d) => sum + d.calls, 0) ?? 0;
  return (
    <div data-slot="tool-detail" className="flex min-w-0 flex-col gap-6">
      {note ? (
        <Text as="p" variant="meta" className="m-0">
          {note}
        </Text>
      ) : null}
      <KeyValueList
        items={[
          {
            label: messages.calls,
            value: messages.callsValue(format.count(tool.calls)),
          },
          {
            label: messages.failed,
            value: messages.failedValue(
              format.count(tool.failed),
              format.percent(tool.failed, tool.calls),
            ),
          },
          { label: messages.median, value: format.elapsed(tool.median_ms) },
          { label: messages.max, value: format.elapsed(tool.max_ms) },
          { label: messages.total, value: format.elapsed(tool.total_ms) },
        ].map(({ label, value }) => ({
          label,
          value: <Value loading={loading}>{value}</Value>,
        }))}
      />
      {error ?? (
        <>
          <Section
            titleAs="h3"
            className="min-w-0"
            title={messages.perDay}
            description={messages.perDayNote(days?.length ?? TOOL_DETAIL_DAYS)}
          >
            {days === undefined || peak === undefined ? (
              <Skeleton
                decorative
                shape="block"
                height={CHART_HEIGHT}
                className="justify-center"
              />
            ) : (
              <BarChart
                compact
                data={days.map((d) => ({ x: d.date, y: d.calls }))}
                yMax={peak.calls || undefined}
                label={messages.perDayChart({
                  name: tool.name,
                  days: days.length,
                  total: format.count(total),
                  peakDay: monthDay(peak.date),
                  peak: format.count(peak.calls),
                })}
                formatX={monthDay}
              />
            )}
          </Section>
          <Section titleAs="h3" className="min-w-0" title={messages.recent}>
            <div className="mb-3 flex flex-wrap gap-2">
              <SegmentedControl
                aria-label={messages.callPick}
                size="sm"
                value={callPick}
                onValueChange={(value) =>
                  onCallPickChange(value as ToolCallPick)
                }
              >
                {PICKS.map((pick) => (
                  <SegmentedControlItem key={pick} value={pick}>
                    {messages.callPicks[pick]}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              <SegmentedControl
                aria-label={messages.callSort}
                size="sm"
                value={callSort}
                onValueChange={(value) =>
                  onCallSortChange(value as ToolCallSort)
                }
              >
                {SORTS.map((sort) => (
                  <SegmentedControlItem key={sort} value={sort}>
                    {messages.callSortBy[sort]}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
            <ToolCalls calls={calls} failedOnly={callPick === "failed"} />
          </Section>
        </>
      )}
    </div>
  );
}
