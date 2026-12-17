import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { BarChart, niceMax, StatValue } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { OperationsFormat, UsageTrendMessages } from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Bucket = UsageSeriesResponse["buckets"][number];
type Unit = UsageSeriesResponse["bucket"];

export type UsageTrendKind = "sessions" | "runTime" | "tokens";

// A BarChart's height with its x labels, so the lines sit in the same box.
const CHART_HEIGHT = "calc(var(--spacing) * 45)";
// The line's plot is one unit a bucket wide and PLOT tall, stretched to its box.
const PLOT = 100;
const TICKS = [1, 0.75, 0.5, 0.25, 0] as const;

const DAY_MS = 86_400_000;

const monthDay = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/**
 * A bucket's UTC hour, its day, or a week's first and last day, so the
 * short first week reads as short on the axis too.
 */
function bucketLabel(bucket: Bucket, unit: Unit): string {
  if (unit === "hour" && bucket.since)
    return `${bucket.since.slice(11, 13)}:00`;
  const days = bucket.days ?? 1;
  if (unit !== "week" || days === 1) return monthDay(bucket.date);
  const last = new Date(Date.parse(bucket.date) + (days - 1) * DAY_MS);
  return `${monthDay(bucket.date)}–${monthDay(last.toISOString())}`;
}

/** What each card counts, how its total and its rows read, and its y axis. */
function kindOf(
  kind: UsageTrendKind,
  format: OperationsFormat,
  messages: UsageTrendMessages,
) {
  switch (kind) {
    case "sessions":
      return {
        pick: (b: Bucket) => b.session_count,
        text: format.count,
        // A quarter of the top is a whole number of sessions.
        top: (values: number[]) => Math.ceil(niceMax(values) / 4) * 4,
        tick: format.count,
      };
    case "runTime":
      return {
        pick: (b: Bucket) => b.run_seconds,
        text: format.duration,
        top: (values: number[]) => niceMax(values.map((s) => s / 3600)) * 3600,
        tick: (seconds: number) =>
          messages.hours(String(Number((seconds / 3600).toPrecision(2)))),
      };
    case "tokens":
      return {
        pick: (b: Bucket) => b.token_count,
        text: format.tokens,
        top: niceMax,
        tick: format.tokens,
      };
  }
}

/**
 * The line through each bucket's value at x = i + 0.5; a single one is a dot
 * (a zero-length stroke with a round cap).
 */
export function trendPath(values: readonly number[], top: number): string {
  return values
    .map((value, day) => {
      const y = (PLOT - (value / top) * PLOT).toFixed(2);
      return `${day === 0 ? "M" : "L"}${day + 0.5} ${y}`;
    })
    .join("")
    .concat(values.length === 1 ? "h0" : "");
}

function TrendLine({
  values,
  labels,
  top,
  tick,
}: {
  readonly values: readonly number[];
  readonly labels: readonly string[];
  readonly top: number;
  readonly tick: (value: number) => string;
}) {
  const first = labels[0];
  const middle = labels[Math.floor(labels.length / 2)];
  const last = labels.at(-1);
  // Hidden whole: the card's table carries the same buckets for screen readers.
  return (
    <div
      data-trend="line"
      aria-hidden="true"
      className="grid grid-cols-[auto_1fr] gap-x-2"
    >
      <div className="relative h-40 w-12 text-right text-caption text-subtle-foreground leading-4 tabular-nums">
        {TICKS.map((share) => (
          <span
            key={share}
            className="absolute right-0 -translate-y-1/2"
            style={{ top: `${(1 - share) * 100}%` }}
          >
            {tick(top * share)}
          </span>
        ))}
      </div>
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${values.length} ${PLOT}`}
        preserveAspectRatio="none"
        className="block h-40 w-full min-w-0 border-border-strong border-b"
      >
        {/* A line every quarter of the plot; the baseline is the border. */}
        {TICKS.slice(0, -1).map((share) => (
          <line
            key={share}
            x1={0}
            x2={values.length}
            y1={(1 - share) * PLOT}
            y2={(1 - share) * PLOT}
            className="stroke-chart-grid"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path
          d={trendPath(values, top)}
          className="fill-none stroke-chart-mark"
          // A lone day's dot needs a wider cap to be seen.
          strokeWidth={values.length === 1 ? 6 : 2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="col-start-2 flex justify-between pt-1 text-caption text-subtle-foreground leading-4 tabular-nums">
        {first && middle && last
          ? [first, middle, last].map((label, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: one bucket is first, middle and last
              <span key={index}>{label}</span>
            ))
          : null}
      </div>
    </div>
  );
}

export interface UsageTrendCardProps {
  readonly kind: UsageTrendKind;
  /**
   * GET /v1/usage/series?bucket=auto `buckets`, oldest first; undefined
   * while read.
   */
  readonly buckets: readonly Bucket[] | undefined;
  /** The same answer's `bucket`: hours, days or weeks. */
  readonly unit: Unit;
  /** In place of the total and chart when the series failed. */
  readonly error?: ReactNode;
  readonly messages?: Partial<UsageTrendMessages> | undefined;
}

/**
 * A period's sessions (bars), run time or tokens (lines) over the buckets
 * the API picked for it, with the total above. The chart is the card's one
 * view; the same buckets are in a table for screen readers.
 */
export function UsageTrendCard({
  kind,
  buckets,
  unit,
  error,
  messages: override,
}: UsageTrendCardProps): JSX.Element {
  const { messages, format } = useOperationsMessages("usageTrend", override);
  const { pick, text, top, tick } = kindOf(kind, format, messages);
  const title = messages[kind];
  // An hour's date repeats; its start does not.
  const rows = (buckets ?? []).map((b) => ({
    key: b.since ?? b.date,
    date: b.date,
    label: bucketLabel(b, unit),
    days: b.days ?? 1,
    value: pick(b),
  }));
  const values = rows.map((row) => row.value);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  // Hours all touch their one day; days and weeks add up to the period.
  const days =
    unit === "hour"
      ? new Set(rows.map((row) => row.date)).size
      : rows.reduce((sum, row) => sum + row.days, 0);
  const label = messages.chart(title, days, unit);
  const yMax = top(values);
  const weeks = unit === "week";
  return (
    <UsageCard card={kind} title={title}>
      <div className="relative flex min-w-0 flex-col gap-3 px-4">
        {error ?? (
          <StatValue className="text-title">
            <Value loading={buckets === undefined} width="9ch">
              {text(values.reduce((sum, value) => sum + value, 0))}
            </Value>
          </StatValue>
        )}
        {error ? null : buckets === undefined ? (
          <Box chart height={CHART_HEIGHT} />
        ) : values.length === 0 ? (
          <p className="m-0 text-control text-muted-foreground">
            {messages.empty}
          </p>
        ) : (
          <>
            {kind === "sessions" ? (
              <BarChart
                label={label}
                data={rows.map((row) => ({ x: row.key, y: row.value }))}
                yMax={yMax}
                formatX={(x) => byKey.get(x)?.label ?? x}
                formatY={tick}
                formatTip={(d) =>
                  `${byKey.get(d.x)?.label ?? d.x} · ${title} ${text(d.y)}`
                }
              />
            ) : (
              <TrendLine
                values={values}
                labels={rows.map((row) => row.label)}
                top={yMax}
                tick={tick}
              />
            )}
            <table className="sr-only">
              <caption>{label}</caption>
              <thead>
                <tr>
                  <th scope="col">{weeks ? messages.week : messages.day}</th>
                  {weeks ? <th scope="col">{messages.days}</th> : null}
                  <th scope="col">{title}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.label}</th>
                    {weeks ? <td>{messages.dayCount(row.days)}</td> : null}
                    <td>{text(row.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </UsageCard>
  );
}
