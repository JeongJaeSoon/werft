import type { ExecutionQueueFlow } from "@werft-ai/contracts/execution-queue";
import {
  SegmentedControl,
  SegmentedControlItem,
  StatValue,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import type { JSX } from "react";

import { useWerft } from "../../provider.tsx";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import {
  QUEUE_HISTORY_MESSAGES,
  type QueueHistoryMessages,
  type QueueHistorySpan,
} from "./queue-history-messages.ts";
import { UsageCard } from "./usage-card.tsx";
import { axisScale } from "./usage-trend.tsx";

export type QueueHistory = NonNullable<ExecutionQueueFlow["history"]>;
type Series = readonly (number | null)[];

const PLOT_HEIGHT = 100;
const CHART_HEIGHT = "10rem";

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

/**
 * The line through `series` at x = minute + 0.5. A null ends it, so a minute
 * no pass recorded stays a gap; a recorded minute between two gaps is a dot
 * (a zero-length stroke with a round cap).
 */
export function seriesPath(series: Series, top: number): string {
  const steps: string[] = [];
  let drawing = false;
  series.forEach((value, minute) => {
    if (value === null) {
      drawing = false;
      return;
    }
    const at = `${minute + 0.5} ${(PLOT_HEIGHT - (value / top) * PLOT_HEIGHT).toFixed(2)}`;
    steps.push(drawing ? `L${at}` : `M${at}h0`);
    drawing = true;
  });
  return steps.join("");
}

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
  /**
   * The seats in use now of all of them; undefined while they are read, null
   * when they could not be.
   */
  readonly seats:
    | { readonly used: number; readonly limit: number }
    | null
    | undefined;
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
  seats,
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
        {seats === null ? null : (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <StatValue>
              <Value loading={seats === undefined} width="6ch">
                {seats &&
                  `${format.count(seats.used)} / ${format.count(seats.limit)}`}
              </Value>
            </StatValue>
            <span className="text-control text-muted-foreground">
              {messages.figure}
            </span>
          </div>
        )}
        {shown === undefined ? (
          <Box chart height={CHART_HEIGHT} />
        ) : highest(shown.execution_slots_used) === null ? (
          <p className="m-0 text-control text-muted-foreground">
            {messages.empty}
          </p>
        ) : (
          <>
            <Plot
              history={shown}
              label={messages.summary(
                messages.spans[span],
                count(shown.execution_slots_used.at(-1)),
                count(shown.sessions_in_line.at(-1)),
                count(highest(shown.sessions_in_line)),
              )}
              format={format}
            />
            <Legend messages={messages} />
            <HistoryTable
              history={shown}
              minutes={ROW_MINUTES[span]}
              messages={messages}
              count={count}
              clock={format.clock}
            />
          </>
        )}
        <p className="m-0 text-caption text-subtle-foreground">
          {messages.note}
        </p>
      </div>
    </UsageCard>
  );
}

const SEATS_LINE = "stroke-chart-mark";
const WAITS_LINE = "stroke-foreground";
// Dashed, so it reads apart from the seats without its colour.
const WAITS_DASH = "4 5";

function Legend({ messages }: { readonly messages: QueueHistoryMessages }) {
  const key = (className: string, dash?: string) => (
    <svg aria-hidden="true" viewBox="0 0 16 2" className="h-0.5 w-4">
      <path
        d="M0 1H16"
        className={className}
        strokeWidth={2}
        strokeDasharray={dash}
      />
    </svg>
  );
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-caption text-muted-foreground">
      <li className="flex items-center gap-1.5">
        {key(SEATS_LINE)}
        {messages.used}
      </li>
      <li className="flex items-center gap-1.5">
        {key(WAITS_LINE, WAITS_DASH)}
        {messages.inLine}
      </li>
      <li>{messages.unrecorded}</li>
    </ul>
  );
}

function Plot({
  history,
  label,
  format,
}: {
  readonly history: QueueHistory;
  readonly label: string;
  readonly format: (typeof OPERATIONS_MESSAGES)["ko"]["format"];
}) {
  const used = history.execution_slots_used;
  const inLine = history.sessions_in_line;
  const { step, intervals } = axisScale(
    Math.max(highest(used) ?? 0, highest(inLine) ?? 0),
    true,
  );
  const top = step * intervals;
  const minutes = inLine.length;
  const at = (minute: number) =>
    format.clock(
      new Date(
        Date.parse(history.from) + minute * history.minute_sec * 1000,
      ).toISOString(),
    );
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <div
          aria-hidden="true"
          className="flex flex-col justify-between text-caption text-subtle-foreground tabular-nums"
          style={{ height: CHART_HEIGHT }}
        >
          <span>{format.count(top)}</span>
          <span>0</span>
        </div>
        <svg
          role="img"
          aria-label={label}
          viewBox={`0 0 ${minutes} ${PLOT_HEIGHT}`}
          preserveAspectRatio="none"
          className="block min-w-0 flex-1 border-border-strong border-b"
          style={{ height: CHART_HEIGHT }}
        >
          <path
            data-series="used"
            d={seriesPath(used, top)}
            className={`fill-none stroke-2 ${SEATS_LINE}`}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          <path
            data-series="in-line"
            d={seriesPath(inLine, top)}
            className={`fill-none stroke-2 ${WAITS_LINE}`}
            strokeDasharray={WAITS_DASH}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <div
        aria-hidden="true"
        className="flex justify-between text-caption text-subtle-foreground tabular-nums"
      >
        <span>{at(0)}</span>
        <span>{at(Math.floor(minutes / 2))}</span>
        <span>{at(minutes - 1)}</span>
      </div>
    </div>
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
    <details className="text-control">
      <summary
        className={`${TOUCH_CLASS} cursor-pointer text-muted-foreground`}
      >
        {messages.table}
      </summary>
      <table className="mt-2 w-full text-left text-caption tabular-nums">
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
              <th scope="row" className="font-normal">
                {clock(row.at)}
              </th>
              <td>{count(row.used)}</td>
              <td>{count(row.limit)}</td>
              <td>{count(row.inLine)}</td>
              <td>{count(row.unrecorded)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
