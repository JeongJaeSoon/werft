import { ChartXAxis, cn } from "@werft-ai/ui";
import type { JSX } from "react";

// The line's plot is one unit between two buckets and PLOT tall, stretched to its box.
const PLOT = 100;
const STEPS = 4;

/**
 * A y axis: a step of 1, 2 or 5 times a power of ten, the smallest that
 * reaches the peak in four steps, and as many steps as reach it. A count
 * steps by whole numbers, at least two of them, so every tick is a whole
 * number of sessions.
 */
export function axisScale(
  peak: number,
  integer: boolean,
): { readonly step: number; readonly intervals: number } {
  const reach = integer ? Math.max(peak, 1) : peak > 0 ? peak : 1;
  const base = 10 ** Math.floor(Math.log10(reach / STEPS));
  const step =
    [1, 2, 5, 10]
      .map((times) => Math.round(times * base * 1e9) / 1e9)
      .find((size) => !(integer && size < 1) && reach <= size * STEPS + 1e-9) ??
    10 * base;
  const intervals = Math.max(integer ? 2 : 1, Math.ceil(peak / step - 1e-9));
  return { step, intervals };
}

/** An axis number with the decimals its step has: 0.5 steps read "1.0". */
export function axisNumber(value: number, step: number): string {
  const digits =
    step >= 1 ? 0 : Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export const monthDay = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** The UTC hour an instant is in. */
export const hourLabel = (since: string) => `${since.slice(11, 13)}:00`;

/** The line's plot width: the first bucket at its left edge, the last at its right. */
const lineWidth = (count: number) => Math.max(1, count - 1);

/**
 * The line through each bucket's value at x = i, from edge to edge as the
 * mockup draws it. A null breaks it; a value between two breaks, or alone, is
 * a dot (a zero-length stroke with a round cap), a lone one in the middle.
 */
export function trendPath(
  values: readonly (number | null)[],
  top: number,
): string {
  return values
    .map((value, at) => {
      if (value === null) return "";
      const starts = (values[at - 1] ?? null) === null;
      const ends = (values[at + 1] ?? null) === null;
      const y = (PLOT - (value / top) * PLOT).toFixed(2);
      const x = values.length === 1 ? 0.5 : at;
      return `${starts ? "M" : "L"}${x} ${y}${starts && ends ? "h0" : ""}`;
    })
    .join("");
}

/** One line of a chart; with several, a dash tells it apart without its hue. */
export interface TrendSeries {
  readonly id: string;
  /** Null where nothing was recorded. */
  readonly values: readonly (number | null)[];
  readonly stroke: string;
  readonly dash?: string | undefined;
}

/** A dollar tick: whole from a $1 step, cents under it, as small as the step below a cent. */
export function dollarTick(value: number, step: number): string {
  if (value === 0 && step < 0.01) return "$0";
  return `$${axisNumber(value, step < 1 ? Math.min(step, 0.01) : step)}`;
}

/** A y axis in dollars for values up to `peak`: its top, and its ticks top first. */
export function dollarAxis(peak: number): {
  readonly top: number;
  readonly ticks: readonly string[];
} {
  const { step, intervals } = axisScale(peak, false);
  return {
    top: step * intervals,
    ticks: Array.from({ length: intervals + 1 }, (_, index) =>
      dollarTick(step * (intervals - index), step),
    ),
  };
}

/** A line's own stroke, beside its name in a legend. */
export function LineKey({
  stroke,
  dash,
}: Pick<TrendSeries, "stroke" | "dash">): JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 2" className="h-0.5 w-5 flex-none">
      <path
        d="M0 1H20"
        className={stroke}
        strokeWidth={2}
        strokeDasharray={dash}
      />
    </svg>
  );
}

export function TrendLine({
  lines,
  labels,
  top,
  ticks,
  tall = false,
}: {
  readonly lines: readonly TrendSeries[];
  /** Spread evenly along the plot: one a value, or fewer. */
  readonly labels: readonly string[];
  readonly top: number;
  /** Top first, one a grid line. */
  readonly ticks: readonly string[];
  /** A card-wide chart's height. */
  readonly tall?: boolean | undefined;
}): JSX.Element {
  const steps = ticks.length - 1;
  const buckets = lines[0]?.values.length ?? labels.length;
  const width = lineWidth(buckets);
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
          "relative w-9 text-right text-caption text-subtle-foreground leading-4",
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
            data-series={line.id}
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
