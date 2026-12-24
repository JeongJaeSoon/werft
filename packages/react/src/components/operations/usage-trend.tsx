import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { BarChart, ChartXAxis, cn, StatValue } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { OperationsFormat, UsageTrendMessages } from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import { spentOn } from "./usage-kpis.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Bucket = UsageSeriesResponse["buckets"][number];
type Unit = UsageSeriesResponse["bucket"];

export type UsageTrendKind = "sessions" | "runTime" | "tokens";

// A small BarChart's height with its labels, so the lines sit in the same box.
const CHART_HEIGHT = "calc(var(--spacing) * 35)";
// The line's plot is one unit between two buckets and PLOT tall, stretched to its box.
const PLOT = 100;
const TREND_STROKE = "stroke-chart-mark";

const DAY_MS = 86_400_000;

/** Tokens as the usage mockup writes them in every language: "27.4M", "512K". */
export function tokenFigure(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(Math.round(n));
}

/**
 * A y axis as the usage mockup draws it: a step of 1, 2 or 5 times a power
 * of ten, the smallest that reaches the peak in five steps, and as many steps
 * as reach it. A count steps by whole numbers, at least two of them, so every
 * tick is a whole number of sessions.
 */
export function axisScale(
  peak: number,
  integer: boolean,
): { readonly step: number; readonly intervals: number } {
  const reach = integer ? Math.max(peak, 1) : peak > 0 ? peak : 1;
  const base = 10 ** Math.floor(Math.log10(reach / 5));
  const step =
    [1, 2, 5, 10]
      .map((times) => Math.round(times * base * 1e9) / 1e9)
      .find((size) => !(integer && size < 1) && reach <= size * 5 + 1e-9) ??
    10 * base;
  const intervals = Math.max(integer ? 2 : 1, Math.ceil(peak / step - 1e-9));
  return { step, intervals };
}

/** An axis number with the decimals its step has: 0.5 steps read "1.0". */
function axisNumber(value: number, step: number): string {
  const digits =
    step >= 1 ? 0 : Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export const monthDay = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/**
 * A bucket's UTC hour, its day, or a week's first and last day, so the
 * short first week reads as short on the axis too.
 */
export function bucketLabel(bucket: Bucket, unit: Unit): string {
  if (unit === "hour" && bucket.since)
    return `${bucket.since.slice(11, 13)}:00`;
  const days = bucket.days ?? 1;
  if (unit !== "week" || days === 1) return monthDay(bucket.date);
  const last = new Date(Date.parse(bucket.date) + (days - 1) * DAY_MS);
  return `${monthDay(bucket.date)}–${monthDay(last.toISOString())}`;
}

/**
 * What each card counts, how its total and its rows read, and its y axis:
 * whether it counts whole things, the unit its ticks count in, and a tick.
 */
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
        integer: true,
        unit: 1,
        tick: (value: number) => format.count(value),
      };
    case "runTime":
      return {
        pick: (b: Bucket) => b.run_seconds,
        text: format.duration,
        integer: false,
        unit: 3600,
        tick: (seconds: number, step: number) =>
          messages.hours(axisNumber(seconds / 3600, step)),
      };
    case "tokens":
      return {
        pick: (b: Bucket) => b.token_count,
        text: tokenFigure,
        integer: false,
        unit: 1,
        tick: (value: number) => tokenFigure(value),
      };
  }
}

/** The line's plot width: the first bucket at its left edge, the last at its right. */
const lineWidth = (count: number) => Math.max(1, count - 1);

/**
 * The line through each bucket's value at x = i, from edge to edge as the
 * mockup draws it; a single one is a dot in the middle (a zero-length stroke
 * with a round cap).
 */
export function trendPath(values: readonly number[], top: number): string {
  return values
    .map((value, day) => {
      const y = (PLOT - (value / top) * PLOT).toFixed(2);
      const x = values.length === 1 ? 0.5 : day;
      return `${day === 0 ? "M" : "L"}${x} ${y}`;
    })
    .join("")
    .concat(values.length === 1 ? "h0" : "");
}

/** One line of a chart; with several, a dash tells it apart without its hue. */
export interface TrendSeries {
  readonly id: string;
  readonly values: readonly number[];
  readonly stroke: string;
  readonly dash?: string | undefined;
}

/** A y axis in dollars for values up to `peak`: its top, and its ticks top first. */
export function dollarAxis(peak: number): {
  readonly top: number;
  readonly ticks: readonly string[];
} {
  const { step, intervals } = axisScale(peak, false);
  return {
    top: step * intervals,
    ticks: Array.from(
      { length: intervals + 1 },
      (_, index) => `$${axisNumber(step * (intervals - index), step)}`,
    ),
  };
}

export function TrendLine({
  lines,
  labels,
  top,
  ticks,
  tall = false,
}: {
  readonly lines: readonly TrendSeries[];
  readonly labels: readonly string[];
  readonly top: number;
  /** Top first, one a grid line. */
  readonly ticks: readonly string[];
  /** A card-wide chart's height. */
  readonly tall?: boolean | undefined;
}): JSX.Element {
  const steps = ticks.length - 1;
  const width = lineWidth(labels.length);
  const height = tall ? "h-40" : "h-27";
  // Hidden whole: the card's table carries the same buckets for screen readers.
  // The same box as a small BarChart's: ticks in 36px, 12px right of the plot.
  return (
    <div
      data-trend="line"
      aria-hidden="true"
      className="grid grid-cols-[auto_1fr] gap-x-2 pt-2.5 pr-3"
    >
      <div
        data-axis="y"
        className={cn(
          "relative w-9 text-right text-2xs text-subtle-foreground leading-4",
          height,
        )}
      >
        {ticks.map((tick, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: ticks can repeat once rounded
            key={index}
            // A tick wider than the column ("2.0時間") runs left, as the mockup's.
            className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
            style={{ top: `${(index / steps) * 100}%` }}
          >
            {tick}
          </span>
        ))}
      </div>
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${width} ${PLOT}`}
        preserveAspectRatio="none"
        className={cn(
          "block w-full min-w-0 border-border-strong border-b",
          height,
        )}
      >
        {/* A line every tick above 0; the baseline is the border. */}
        {ticks.slice(0, -1).map((_, index) => (
          <line
            // biome-ignore lint/suspicious/noArrayIndexKey: one line a tick
            key={index}
            x1={0}
            x2={width}
            y1={(index / steps) * PLOT}
            y2={(index / steps) * PLOT}
            className="stroke-chart-grid"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {lines.map((line) => (
          <path
            key={line.id}
            d={trendPath(line.values, top)}
            className={cn("fill-none", line.stroke)}
            // A lone day's dot needs a wider cap to be seen.
            strokeWidth={line.values.length === 1 ? 6 : 2}
            strokeDasharray={line.dash}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <ChartXAxis labels={labels} place="point" />
    </div>
  );
}

/**
 * Each bucket's whole spend as a line, with the same buckets in a table for
 * screen readers.
 */
export function CostLine({
  buckets,
  unit,
  label,
  usd,
}: {
  readonly buckets: readonly Bucket[];
  readonly unit: Unit;
  /** Names the chart to screen readers. */
  readonly label: string;
  readonly usd: (value: number) => string;
}): JSX.Element {
  const labels = buckets.map((bucket) => bucketLabel(bucket, unit));
  const values = buckets.map(spentOn);
  return (
    <>
      <TrendLine
        lines={[{ id: "cost", values, stroke: TREND_STROKE }]}
        labels={labels}
        {...dollarAxis(Math.max(0, ...values))}
      />
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {values.map((value, index) => (
            <tr key={buckets[index]?.since ?? buckets[index]?.date}>
              <th scope="row">{labels[index]}</th>
              <td>{usd(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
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
  const {
    pick,
    text,
    integer,
    unit: tickUnit,
    tick,
  } = kindOf(kind, format, messages);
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
  const { step, intervals } = axisScale(
    Math.max(0, ...values) / tickUnit,
    integer,
  );
  const yMax = step * intervals * tickUnit;
  const ticks = Array.from({ length: intervals + 1 }, (_, index) =>
    tick(step * (intervals - index) * tickUnit, step),
  );
  const weeks = unit === "week";
  return (
    <UsageCard card={kind} title={title}>
      <div className="relative flex min-w-0 flex-col gap-2 px-4">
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
                small
                label={label}
                data={rows.map((row) => ({ x: row.key, y: row.value }))}
                yMax={yMax}
                yIntervals={intervals}
                formatX={(x) => byKey.get(x)?.label ?? x}
                formatY={(value) => tick(value, step)}
                formatTip={(d) =>
                  `${byKey.get(d.x)?.label ?? d.x} · ${title} ${text(d.y)}`
                }
              />
            ) : (
              <TrendLine
                lines={[{ id: kind, values, stroke: TREND_STROKE }]}
                labels={rows.map((row) => row.label)}
                top={yMax}
                ticks={ticks}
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
