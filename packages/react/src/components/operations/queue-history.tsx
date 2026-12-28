import type { ExecutionQueueFlow } from "@werft-ai/contracts/execution-queue";
import { SegmentedControl, SegmentedControlItem } from "@werft-ai/ui";
import type { JSX } from "react";

import { useWerft } from "../../provider.tsx";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { Box } from "./placeholders.tsx";
import {
  QUEUE_HISTORY_MESSAGES,
  type QueueHistoryMessages,
  type QueueHistorySpan,
} from "./queue-history-messages.ts";
import { RUNNING_NOW_MESSAGES } from "./running-now-messages.ts";
import { UsageCard } from "./usage-card.tsx";
import { axisScale, LineKey, TrendLine, TrendReader } from "./usage-trend.tsx";

export type QueueHistory = NonNullable<ExecutionQueueFlow["history"]>;
type Series = readonly (number | null)[];

/** How many times the axis picks its labels from, spread over the span. */
const TIMES = 60;

/** The minutes each span of the seats chart draws. */
export const SEAT_SPAN_MINUTES: Readonly<Record<QueueHistorySpan, number>> = {
  hour: 60,
  day: 1440,
};
/** The minutes one row of its table covers. */
const ROW_MINUTES: Readonly<Record<QueueHistorySpan, number>> = {
  hour: 10,
  day: 60,
};

const present = (series: Series) =>
  series.filter((value): value is number => value !== null);

const highest = (series: Series) => {
  const known = present(series);
  return known.length === 0 ? null : Math.max(...known);
};

/** The history's last `minutes`, or all of it when it is shorter. */
export function lastMinutes(
  history: QueueHistory,
  minutes: number,
): QueueHistory {
  const dropped = Math.max(0, history.sessions_in_line.length - minutes);
  return {
    ...history,
    from: new Date(
      Date.parse(history.from) + dropped * history.minute_sec * 1000,
    ).toISOString(),
    sessions_in_line: history.sessions_in_line.slice(dropped),
    execution_slots_used: history.execution_slots_used.slice(dropped),
    execution_slot_limit: history.execution_slot_limit.slice(dropped),
  };
}

/**
 * The history in rows of `minutes`: the most seats used, the longest line,
 * the last seat count, and the minutes with no sample.
 */
export function historyRows(history: QueueHistory, minutes: number) {
  const start = Date.parse(history.from);
  return Array.from(
    { length: Math.ceil(history.sessions_in_line.length / minutes) },
    (_, row) => {
      const slice = (series: Series) =>
        series.slice(row * minutes, (row + 1) * minutes);
      const inLine = slice(history.sessions_in_line);
      return {
        at: new Date(
          start + row * minutes * history.minute_sec * 1000,
        ).toISOString(),
        used: highest(slice(history.execution_slots_used)),
        inLine: highest(inLine),
        limit: present(slice(history.execution_slot_limit)).at(-1) ?? null,
        unrecorded: inLine.length - present(inLine).length,
      };
    },
  );
}

export interface QueueHistoryChartProps {
  /** `GET /v1/execution-queue` `history`; undefined while it is read. */
  readonly history: QueueHistory | undefined;
  readonly span: QueueHistorySpan;
  readonly onSpanChange: (span: QueueHistorySpan) => void;
  readonly messages?: Partial<QueueHistoryMessages> | undefined;
}

/**
 * The installation's execution seats in use and the sessions in line for one,
 * minute by minute over the last hour or the last 24. A minute the scheduler
 * did not record is a gap, never filled in.
 */
export function QueueHistoryChart({
  history,
  span,
  onSpanChange,
  messages: override,
}: QueueHistoryChartProps): JSX.Element {
  const { locale } = useWerft();
  const messages = { ...QUEUE_HISTORY_MESSAGES[locale], ...override };
  const { format } = OPERATIONS_MESSAGES[locale];
  const shown = history && lastMinutes(history, SEAT_SPAN_MINUTES[span]);
  const count = (value: number | null | undefined) =>
    value == null ? messages.none : format.count(value);
  return (
    <UsageCard
      card="seats"
      title={messages.title}
      views={
        <SegmentedControl
          aria-label={messages.span}
          size="sm"
          value={span}
          onValueChange={(value) => onSpanChange(value as QueueHistorySpan)}
        >
          {(["hour", "day"] as const).map((id) => (
            <SegmentedControlItem key={id} value={id}>
              {messages.spans[id]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      }
    >
      <div
        data-slot="queue-history"
        className="flex min-w-0 flex-col gap-2 px-4"
      >
        {shown === undefined ? (
          <Box chart height="calc(var(--spacing) * 63)" />
        ) : highest(shown.execution_slots_used) === null ? (
          <p className="m-0 text-control text-muted-foreground">
            {messages.empty}
          </p>
        ) : (
          <>
            <Plot
              history={shown}
              span={span}
              messages={messages}
              count={count}
              label={messages.summary(
                messages.spans[span],
                count(shown.execution_slots_used.at(-1)),
                count(shown.sessions_in_line.at(-1)),
                count(highest(shown.sessions_in_line)),
              )}
            />
            <Legend history={shown} messages={messages} />
            <HistoryTable
              history={shown}
              minutes={ROW_MINUTES[span]}
              messages={messages}
              count={count}
              clock={format.clock}
            />
          </>
        )}
      </div>
    </UsageCard>
  );
}

const SEATS = { stroke: "stroke-chart-mark" } as const;
// Dashed, so it reads apart from the seats without its colour.
const WAITS = { stroke: "stroke-series-2", dash: "4 5" } as const;

/** What each line is, and the longest line of the span and when it was. */
function Legend({
  history,
  messages,
}: {
  readonly history: QueueHistory;
  readonly messages: QueueHistoryMessages;
}) {
  const { locale } = useWerft();
  const { count, unrecorded } = RUNNING_NOW_MESSAGES[locale].line;
  const { format } = OPERATIONS_MESSAGES[locale];
  const inLine = history.sessions_in_line;
  const peak = highest(inLine);
  const at =
    Date.parse(history.from) + inLine.indexOf(peak) * history.minute_sec * 1000;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-caption text-muted-foreground">
      <li className="flex items-center gap-2">
        <LineKey {...SEATS} />
        {messages.used}
      </li>
      <li className="flex items-center gap-2">
        <LineKey {...WAITS} />
        {messages.inLine}
      </li>
      {inLine.includes(null) ? <li>{messages.unrecorded}</li> : null}
      <li className="md:ml-auto">
        {messages.highestInLine}{" "}
        <span className="font-medium text-foreground tabular-nums">
          {peak === null ? unrecorded : count(format.count(peak))}
        </span>
        {peak ? ` · ${format.clock(new Date(at).toISOString())}` : null}
      </li>
    </ul>
  );
}

function Plot({
  history,
  span,
  messages,
  count,
  label,
}: {
  readonly history: QueueHistory;
  readonly span: QueueHistorySpan;
  readonly messages: QueueHistoryMessages;
  readonly count: (value: number | null | undefined) => string;
  readonly label: string;
}) {
  const { locale } = useWerft();
  const { format } = OPERATIONS_MESSAGES[locale];
  const used = history.execution_slots_used;
  const inLine = history.sessions_in_line;
  const { step, intervals } = axisScale(
    Math.max(highest(used) ?? 0, highest(inLine) ?? 0),
    true,
  );
  const times = Math.min(inLine.length, TIMES);
  const at = (minute: number) =>
    format.clock(
      new Date(
        Date.parse(history.from) + minute * history.minute_sec * 1000,
      ).toISOString(),
    );
  return (
    <TrendReader
      label={label}
      count={inLine.length}
      step={span === "hour" ? 1 : 10}
      far={span === "hour" ? 10 : 60}
      at={(minute) => ({
        when: at(minute),
        parts: [
          { name: messages.used, value: count(used[minute]), mark: SEATS },
          { name: messages.inLine, value: count(inLine[minute]), mark: WAITS },
          {
            name: messages.limit,
            value: count(history.execution_slot_limit[minute]),
          },
        ],
      })}
    >
      <TrendLine
        tall
        lines={[
          { id: "used", values: used, ...SEATS },
          { id: "in-line", values: inLine, ...WAITS },
        ]}
        labels={Array.from({ length: times }, (_, index) =>
          at(
            Math.round((index * (inLine.length - 1)) / Math.max(1, times - 1)),
          ),
        )}
        top={step * intervals}
        ticks={Array.from({ length: intervals + 1 }, (_, index) =>
          format.count(step * (intervals - index)),
        )}
      />
    </TrendReader>
  );
}

function HistoryTable({
  history,
  minutes,
  messages,
  count,
  clock,
}: {
  readonly history: QueueHistory;
  readonly minutes: number;
  readonly messages: QueueHistoryMessages;
  readonly count: (value: number | null) => string;
  readonly clock: (iso: string) => string;
}) {
  return (
    // The page around it must not grow by what is not seen.
    <div className="sr-only">
      <table>
        <caption>{messages.title}</caption>
        <thead>
          <tr>
            <th scope="col">{messages.time}</th>
            <th scope="col">{messages.highestUsed}</th>
            <th scope="col">{messages.limit}</th>
            <th scope="col">{messages.highestInLine}</th>
            <th scope="col">{messages.unrecordedMinutes}</th>
          </tr>
        </thead>
        <tbody>
          {historyRows(history, minutes).map((row) => (
            <tr key={row.at}>
              <th scope="row">{clock(row.at)}</th>
              <td>{count(row.used)}</td>
              <td>{count(row.limit)}</td>
              <td>{count(row.inLine)}</td>
              <td>{count(row.unrecorded)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
