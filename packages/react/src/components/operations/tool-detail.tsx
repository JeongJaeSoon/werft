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

import { CutWords, withCode } from "../session/cut-words.tsx";
import type {
  ToolCallPick,
  ToolCallSort,
  ToolDetailMessages,
} from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { ToolCalls, type ToolCallsProps } from "./tool-calls.tsx";
import type { UsageTool, UsageToolCall } from "./tools.ts";
import { hourLabel, monthDay } from "./usage-trend.tsx";
import { useOperationsMessages } from "./use-messages.ts";

/** The calls the panel lists; a host asks the API for this many. */
export const TOOL_DETAIL_CALLS = 20;
/** The days the chart draws, the period's last. */
export const TOOL_DETAIL_DAYS = 14;

const CHART_HEIGHT = "5.25rem";
const PICKS: readonly ToolCallPick[] = ["failed", "all"];
const SORTS: readonly ToolCallSort[] = ["recent", "slowest"];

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
  /** The same answer's `per_hour`, drawn in place of the days when it came. */
  readonly perHour?:
    | readonly { readonly since: string; readonly calls: number }[]
    | undefined;
  /** `GET /v1/usage/tools/{name}/calls` `calls`; undefined while it is read. */
  readonly calls: readonly UsageToolCall[] | undefined;
  readonly callPick: ToolCallPick;
  readonly onCallPickChange: (pick: ToolCallPick) => void;
  readonly callSort: ToolCallSort;
  readonly onCallSortChange: (sort: ToolCallSort) => void;
  readonly modelCallLink?: ToolCallsProps["modelCallLink"];
  /** Shown in place of the chart and the calls when they could not be read. */
  readonly error?: ReactNode | undefined;
  readonly messages?: Partial<ToolDetailMessages> | undefined;
}

/**
 * One tool in a side panel whose heading is the tool's name: its figures, its
 * calls per day or hour, and the failed ones or all of them, each with its
 * session.
 */
export function ToolDetail({
  tool,
  loading = false,
  note,
  perDay,
  perHour,
  calls,
  callPick,
  onCallPickChange,
  callSort,
  onCallSortChange,
  modelCallLink,
  error,
  messages: override,
}: ToolDetailProps): JSX.Element {
  const { messages, format } = useOperationsMessages("toolDetail", override);
  const bars = perHour
    ? perHour.map(({ since, calls }) => ({ x: since, y: calls }))
    : perDay
        ?.slice(-TOOL_DETAIL_DAYS)
        .map(({ date, calls }) => ({ x: date, y: calls }));
  const peak = bars?.reduce(
    (a, b) => (b.y > a.y ? b : a),
    bars[0] ?? { x: "", y: 0 },
  );
  const total = format.count(bars?.reduce((sum, bar) => sum + bar.y, 0) ?? 0);
  const chartLabel = (count: number, top: { x: string; y: number }) =>
    perHour
      ? messages.perHourChart({
          name: tool.name,
          hours: count,
          total,
          peakHour: hourLabel(top.x),
          peak: format.count(top.y),
        })
      : messages.perDayChart({
          name: tool.name,
          days: count,
          total,
          peakDay: monthDay(top.x),
          peak: format.count(top.y),
        });
  return (
    <div data-slot="tool-detail" className="flex min-w-0 flex-col gap-6">
      {note ? (
        <Text as="div" variant="meta" className="wrap-anywhere">
          <CutWords
            key={note}
            more={messages.noteMore}
            less={messages.noteLess}
            height="max-h-[3lh]"
          >
            {withCode(note)}
          </CutWords>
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
          { label: messages.median, value: format.toolTime(tool.median_ms) },
          { label: messages.max, value: format.toolTime(tool.max_ms) },
          { label: messages.total, value: format.toolTime(tool.total_ms) },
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
            title={perHour ? messages.perHour : messages.perDay}
            description={
              perHour
                ? messages.perHourNote(perHour.length)
                : messages.perDayNote(bars?.length ?? TOOL_DETAIL_DAYS)
            }
          >
            {bars === undefined || peak === undefined ? (
              <Skeleton
                decorative
                shape="block"
                height={CHART_HEIGHT}
                className="justify-center"
              />
            ) : (
              <BarChart
                compact
                data={bars}
                yMax={peak.y || undefined}
                label={chartLabel(bars.length, peak)}
                formatX={perHour ? hourLabel : monthDay}
              />
            )}
          </Section>
          <Section titleAs="h3" className="min-w-0" title={messages.recent}>
            <div className="mb-3 flex flex-wrap gap-2">
              <SegmentedControl
                aria-label={messages.callPick}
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
            <ToolCalls
              calls={calls}
              failedOnly={callPick === "failed"}
              modelCallLink={modelCallLink}
            />
          </Section>
        </>
      )}
    </div>
  );
}
