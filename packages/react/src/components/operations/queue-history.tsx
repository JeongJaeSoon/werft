import type { ExecutionQueueFlow } from "@werft-ai/contracts/execution-queue";
import { Card, CardContent, Section } from "@werft-ai/ui";
import type { JSX } from "react";

import { useWerft } from "../../provider.tsx";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { Box } from "./placeholders.tsx";
import {
  QUEUE_HISTORY_MESSAGES,
  type QueueHistoryMessages,
} from "./queue-history-messages.ts";

export type QueueHistory = NonNullable<ExecutionQueueFlow["history"]>;
type Series = readonly (number | null)[];

// The plot is one unit a minute wide and PLOT_HEIGHT tall, stretched to its
// box; the top keeps a tenth of it above the highest value.
const PLOT_HEIGHT = 100;
const CHART_HEIGHT = "10rem";
const MINUTES_AN_HOUR = 60;

const present = (series: Series) =>
  series.filter((value): value is number => value !== null);

/** The top of the y axis: the highest value with a tenth more, at least 1. */
export function plotTop(...series: Series[]): number {
  return Math.max(1, Math.ceil(Math.max(0, ...series.flatMap(present)) * 1.1));
}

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

/** Each hour from `from`: its highest wait, its last slot count, its gaps. */
export function hourRows(history: QueueHistory) {
  const hours = Math.ceil(history.sessions_in_line.length / MINUTES_AN_HOUR);
  const start = Date.parse(history.from);
  return Array.from({ length: hours }, (_, hour) => {
    const slice = (series: Series) =>
      series.slice(hour * MINUTES_AN_HOUR, (hour + 1) * MINUTES_AN_HOUR);
    const inLine = slice(history.sessions_in_line);
    const waits = present(inLine);
    return {
      at: new Date(
        start + hour * MINUTES_AN_HOUR * history.minute_sec * 1000,
      ).toISOString(),
      highest: waits.length === 0 ? null : Math.max(...waits),
      slots: present(slice(history.execution_slot_limit)).at(-1) ?? null,
      unrecorded: inLine.length - waits.length,
    };
  });
}

export interface QueueHistoryChartProps {
  /** `GET /v1/execution-queue` `history`; undefined while it is read. */
  readonly history: QueueHistory | undefined;
  readonly messages?: Partial<QueueHistoryMessages> | undefined;
}

/**
 * Sessions waiting for a slot each minute over the last day, under the
 * concurrent slots line. A minute the scheduler did not record is a gap,
 * never filled in.
 */
export function QueueHistoryChart({
  history,
  messages: override,
}: QueueHistoryChartProps): JSX.Element {
  const { locale } = useWerft();
  const messages = { ...QUEUE_HISTORY_MESSAGES[locale], ...override };
  const { format } = OPERATIONS_MESSAGES[locale];
  return (
    <Section
      title={messages.title}
      description={messages.description}
      actions={<Legend messages={messages} />}
    >
      <Card>
        <CardContent>
          {history === undefined ? (
            <Box chart height={CHART_HEIGHT} />
          ) : present(history.sessions_in_line).length === 0 ? (
            <p className="text-muted-foreground text-sm">{messages.empty}</p>
          ) : (
            <Plot history={history} messages={messages} format={format} />
          )}
        </CardContent>
      </Card>
    </Section>
  );
}

function Legend({ messages }: { readonly messages: QueueHistoryMessages }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-0.5 w-4 bg-chart-mark" />
        {messages.inLine}
      </li>
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-0 w-4 border-foreground border-t-2 border-dashed"
        />
        {messages.slots}
      </li>
      <li>{messages.unrecorded}</li>
    </ul>
  );
}

function Plot({
  history,
  messages,
  format,
}: {
  readonly history: QueueHistory;
  readonly messages: QueueHistoryMessages;
  readonly format: (typeof OPERATIONS_MESSAGES)["ko"]["format"];
}) {
  const inLine = history.sessions_in_line;
  const slots = history.execution_slot_limit;
  const top = plotTop(inLine, slots);
  const minutes = inLine.length;
  const latest = inLine.at(-1);
  const latestSlots = present(slots).at(-1);
  const label = messages.summary(
    latest == null ? messages.none : format.count(latest),
    Math.max(...present(inLine)),
    latestSlots === undefined ? messages.none : format.count(latestSlots),
  );
  const hours = Math.round((minutes * history.minute_sec) / 3600);
  return (
    <div data-slot="queue-history" className="flex flex-col gap-2">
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
            data-series="slots"
            d={seriesPath(slots, top)}
            className="fill-none stroke-2 stroke-foreground"
            strokeDasharray="4 3"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          <path
            data-series="in-line"
            d={seriesPath(inLine, top)}
            className="fill-none stroke-2 stroke-chart-mark"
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
        <span>{messages.hoursAgo(hours)}</span>
        <span>{messages.hoursAgo(Math.round(hours / 2))}</span>
        <span>{messages.now}</span>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">
          {messages.table}
        </summary>
        <table className="mt-2 w-full text-left text-caption tabular-nums">
          <thead>
            <tr>
              <th scope="col">{messages.hour}</th>
              <th scope="col">{messages.highestInLine}</th>
              <th scope="col">{messages.slots}</th>
              <th scope="col">{messages.unrecordedMinutes}</th>
            </tr>
          </thead>
          <tbody>
            {hourRows(history).map((row) => (
              <tr key={row.at}>
                <th scope="row" className="font-normal">
                  {format.clock(row.at)}
                </th>
                <td>
                  {row.highest === null
                    ? messages.none
                    : format.count(row.highest)}
                </td>
                <td>
                  {row.slots === null ? messages.none : format.count(row.slots)}
                </td>
                <td>{format.count(row.unrecorded)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
