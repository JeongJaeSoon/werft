import {
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";

/** A hue of a chart split by name: the four largest, then the grey rest. */
export type BarChartSeries = 1 | 2 | 3 | 4 | "rest";

const SERIES_FILL: Record<BarChartSeries, string> = {
  1: "bg-series-1",
  2: "bg-series-2",
  3: "bg-series-3",
  4: "bg-series-4",
  rest: "bg-series-rest",
};

export interface BarChartSegment {
  readonly value: number;
  readonly series: BarChartSeries;
}

export interface BarChartDatum {
  /** The bar's key, such as a UTC date "2026-10-24"; formatX draws it. */
  readonly x: string;
  readonly y: number;
  /**
   * A bar whose value is not final yet, drawn hatched instead of solid; a
   * stacked bar keeps its hues and takes one hatch layer over the whole bar.
   */
  readonly partial?: boolean | undefined;
  /**
   * The bar stacked from the bottom up, each part its share of `y`. The
   * hatching alone is not read out, so its tooltip must say it is partial.
   */
  readonly segments?: readonly BarChartSegment[] | undefined;
}

/** A stacked bar's parts, each its share of the bar's height. */
function stack(
  segments: readonly BarChartSegment[],
  total: number,
): JSX.Element[] {
  return segments
    .filter((segment) => segment.value > 0)
    .map((segment) => (
      <span
        key={segment.series}
        data-series={segment.series}
        className={cn("block w-full", SERIES_FILL[segment.series])}
        style={{
          height: `${((segment.value / total) * 100).toFixed(1)}%`,
        }}
      />
    ));
}

export interface BarChartProps {
  /** Oldest first. */
  readonly data: readonly BarChartDatum[];
  /** Names the chart: what is counted and over which period. */
  readonly label: string;
  /** The x labels under the plot: first, middle and last. */
  readonly formatX: (x: string) => string;
  /** The y ticks, one a grid line; full chart only. */
  readonly formatY?: ((y: number) => string) | undefined;
  /**
   * How many grid steps the y axis has from 0 to `yMax`, so a top picked for
   * whole-number steps keeps them; four by default.
   */
  readonly yIntervals?: number | undefined;
  /**
   * A small card's chart as the mockup draws it: 140px with its labels, 11px
   * axis text, and x labels under their bars, as many as fit.
   */
  readonly small?: boolean | undefined;
  /**
   * One bar's tooltip, which is also its accessible name. A custom one must
   * say when the bar is partial; the hatching alone is not read out.
   */
  readonly formatTip?: ((datum: BarChartDatum) => string) | undefined;
  /** What the default tooltip adds to a partial bar. */
  readonly partialLabel?: string | undefined;
  /** The top of the y axis; by default the largest value rounded up. */
  readonly yMax?: number | undefined;
  /**
   * A summary beside other figures: 64px, no y axis, first and last x labels, no focus.
   * The label is then the only text a screen reader gets, so it should say
   * the period, the total and the busiest day.
   */
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

// A full plot is 160px, a small one 108 under 10px for its top tick; a
// compact one 64px with a grid line every 16. A full plot's grid lines are
// one a y step.
const PLOT_HEIGHT = {
  full: "h-40",
  small: "h-27",
  compact: "h-16 bg-size-[100%_16px]",
};

/** Every `step`th index from the first, and the last; one too close before the last is dropped. */
function everyStep(count: number, step: number): number[] {
  const picked: number[] = [];
  for (let index = 0; index < count - 1; index += step)
    if (count - 1 - index >= step) picked.push(index);
  return count > 0 ? [...picked, count - 1] : [];
}

/**
 * At most `most` indexes out of `count`, evenly apart from the first, and
 * the last. Every index differs, so one bucket gets one label.
 */
export function axisLabelIndexes(count: number, most: number): number[] {
  return everyStep(count, Math.max(1, Math.ceil(count / most)));
}

// The mockup's small chart: y ticks end 8px before the plot, which starts
// 44px in and stops 12px short of the chart's right edge.
const CHART_SIDES = 56;
// An 11px Geist axis character's width, a little over what it draws: "1",
// "/" and ":" are narrow, the other figures and "–" about 7px. And the least
// room left between two labels.
const NARROW = new Map([
  ["1", 5],
  ["/", 4.6],
  [":", 3.4],
  [".", 3.4],
]);
const labelWidth = (label: string) =>
  [...label].reduce((sum, char) => sum + (NARROW.get(char) ?? 7), 0);
const LABEL_GAP = 8;

/** A bar's label centres under its bar; a line's first and last end at the plot's edges. */
export type XAxisPlace = "band" | "point";

function labelAnchor(
  index: number,
  count: number,
  place: XAxisPlace,
): { readonly at: number; readonly align: "start" | "middle" | "end" } {
  if (place === "band") return { at: (index + 0.5) / count, align: "middle" };
  if (count === 1) return { at: 0.5, align: "middle" };
  const at = index / (count - 1);
  return { at, align: at === 0 ? "start" : at === 1 ? "end" : "middle" };
}

/** Each picked label's estimated [left, right] in px on a plot `plot` wide. */
export function xLabelBoxes(
  labels: readonly string[],
  indexes: readonly number[],
  place: XAxisPlace,
  plot: number,
): [number, number][] {
  return indexes.map((index) => {
    const width = labelWidth(labels[index] ?? "");
    const { at, align } = labelAnchor(index, labels.length, place);
    const left =
      at * plot - (align === "start" ? 0 : align === "end" ? width : width / 2);
    return [left, left + width];
  });
}

/**
 * The mockup's x labels: every ceil(count / 4)th, or every ceil(count / 8)th
 * on a chart 420px or wider, and the last. While two would come within
 * LABEL_GAP on a plot `plot` px wide, the step grows; a plot not laid out
 * yet (0) keeps the mockup's step.
 */
export function fittedLabelIndexes(
  labels: readonly string[],
  place: XAxisPlace,
  plot: number,
): number[] {
  const count = labels.length;
  const most = plot + CHART_SIDES >= 420 ? 8 : 4;
  for (let step = Math.max(1, Math.ceil(count / most)); step < count; step++) {
    const picked = everyStep(count, step);
    const boxes = xLabelBoxes(labels, picked, place, plot);
    if (
      plot <= 0 ||
      boxes.every(
        ([left], index) =>
          index === 0 || left - (boxes[index - 1]?.[1] ?? 0) >= LABEL_GAP,
      )
    )
      return picked;
  }
  return count > 0 ? [count - 1] : [];
}

/**
 * A small chart's x labels, as many as fit the plot's measured width. It
 * sits in the plot's grid column, so its width is the plot's.
 */
export function ChartXAxis({
  labels,
  place,
}: {
  readonly labels: readonly string[];
  readonly place: XAxisPlace;
}): JSX.Element {
  const axis = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState(0);
  useLayoutEffect(() => {
    const node = axis.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      setPlot(entry?.contentRect.width ?? 0),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={axis}
      aria-hidden="true"
      data-axis="x"
      className="relative col-start-2 h-5.5 text-2xs text-subtle-foreground leading-4"
    >
      {fittedLabelIndexes(labels, place, plot).map((index) => {
        const { at, align } = labelAnchor(index, labels.length, place);
        const style: CSSProperties =
          align === "start"
            ? { left: 0 }
            : align === "end"
              ? { right: 0 }
              : { left: `${at * 100}%`, translate: "-50%" };
        return (
          <span
            key={index}
            className="absolute top-1 whitespace-nowrap"
            style={style}
          >
            {labels[index]}
          </span>
        );
      })}
    </div>
  );
}

/** The largest value rounded up to 2, 4, 6… times its power of ten. */
export function niceMax(values: readonly number[]): number {
  const max = Math.max(0, ...values);
  if (max === 0) return 1;
  const unit = 2 * 10 ** Math.floor(Math.log10(max));
  return Math.ceil(max / unit) * unit;
}

const HATCH =
  "bg-[repeating-linear-gradient(135deg,var(--werft-chart-mark)_0_2px,transparent_2px_6px)] shadow-[inset_0_0_0_1px_var(--werft-chart-mark)]";

/**
 * Bars over days for one series, in greys. The full chart is one Tab stop:
 * ← → move between bars, Home and End jump to the ends, and the bar under
 * the pointer or focus shows its tooltip.
 */
export function BarChart({
  data,
  label,
  formatX,
  formatY = String,
  partialLabel = "집계 중",
  formatTip = (datum) =>
    [
      formatX(datum.x),
      formatY(datum.y),
      ...(datum.partial ? [partialLabel] : []),
    ].join(" · "),
  yMax,
  yIntervals = 4,
  small = false,
  compact = false,
  className,
}: BarChartProps): JSX.Element {
  const top = yMax ?? niceMax(data.map((datum) => datum.y));
  const height = (y: number) =>
    `${Math.min(100, Math.max(0, (y / top) * 100)).toFixed(1)}%`;
  const first = data[0];
  const middle = data[Math.floor(data.length / 2)];
  const last = data.at(-1);

  if (compact) {
    return (
      <div data-slot="bar-chart" data-compact="" className={className}>
        <div
          role="img"
          aria-label={label}
          className={cn(
            "flex items-end gap-0.5 border-border-strong border-b bg-[linear-gradient(var(--werft-chart-grid)_1px,transparent_1px)]",
            PLOT_HEIGHT.compact,
          )}
        >
          {data.map((datum) => (
            <span
              key={datum.x}
              className="flex h-full min-w-0 flex-1 items-end"
            >
              <span
                className={cn(
                  "block w-full rounded-t-[4px]",
                  datum.partial ? HATCH : "bg-chart-mark",
                )}
                style={{ height: height(datum.y) }}
              />
            </span>
          ))}
        </div>
        {first && last ? (
          <div
            aria-hidden="true"
            className="flex justify-between pt-1 text-caption text-subtle-foreground leading-4 tabular-nums"
          >
            <span>{formatX(first.x)}</span>
            <span>{formatX(last.x)}</span>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <FullChart
      data={data}
      label={label}
      ticks={Array.from({ length: yIntervals + 1 }, (_, step) =>
        formatY((top * (yIntervals - step)) / yIntervals),
      )}
      xAxis={
        small ? (
          <ChartXAxis
            labels={data.map((datum) => formatX(datum.x))}
            place="band"
          />
        ) : (
          <div
            aria-hidden="true"
            data-axis="x"
            className="col-start-2 flex justify-between pt-1 text-caption text-subtle-foreground leading-4 tabular-nums"
          >
            {/* One or two bars have no middle of their own to label again. */}
            {[...new Set([first, middle, last])].map((datum, index) =>
              datum ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: two periods can format alike
                <span key={index}>{formatX(datum.x)}</span>
              ) : null,
            )}
          </div>
        )
      }
      small={small}
      height={height}
      formatTip={formatTip}
      className={className}
    />
  );
}

function FullChart({
  data,
  label,
  ticks,
  xAxis,
  small,
  height,
  formatTip,
  className,
}: {
  readonly data: readonly BarChartDatum[];
  readonly label: string;
  readonly ticks: readonly string[];
  readonly xAxis: JSX.Element;
  readonly small: boolean;
  readonly height: (y: number) => string;
  readonly formatTip: (datum: BarChartDatum) => string;
  readonly className?: string | undefined;
}): JSX.Element {
  // The bar that takes Tab (the latest by default) and the one showing a tip.
  const [focusIndex, setFocusIndex] = useState(data.length - 1);
  const [tipIndex, setTipIndex] = useState<number | null>(null);
  // New data can leave the remembered bar out of range; the latest takes Tab.
  const current =
    focusIndex >= 0 && focusIndex < data.length ? focusIndex : data.length - 1;
  const [tipLeft, setTipLeft] = useState(0);
  const figure = useRef<HTMLElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const bars = useRef<(HTMLButtonElement | null)[]>([]);
  const tipDatum = tipIndex === null ? undefined : data[tipIndex];

  // Centre the tip over its bar, kept inside the chart.
  useLayoutEffect(() => {
    if (tipIndex === null) return;
    const box = figure.current?.getBoundingClientRect();
    const bar = bars.current[tipIndex]?.getBoundingClientRect();
    const width = tip.current?.offsetWidth ?? 0;
    if (!box || !bar) return;
    const centre = bar.left - box.left + bar.width / 2 - width / 2;
    setTipLeft(Math.min(Math.max(0, centre), box.width - width));
  }, [tipIndex]);

  // Escape hides the tip wherever focus is, without moving the pointer or
  // focus (WCAG 1.4.13).
  useEffect(() => {
    if (tipIndex === null) return;
    const hide = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setTipIndex(null);
    };
    window.addEventListener("keydown", hide);
    return () => window.removeEventListener("keydown", hide);
  }, [tipIndex]);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const at = Math.floor(
      ((event.clientX - box.left) / box.width) * data.length,
    );
    setTipIndex(Math.min(Math.max(0, at), data.length - 1));
  };

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: data.length - 1,
    }[event.key];
    if (to === undefined || to < 0 || to >= data.length) return;
    event.preventDefault();
    setFocusIndex(to);
    bars.current[to]?.focus();
  };

  return (
    <figure
      ref={figure}
      data-slot="bar-chart"
      aria-label={label}
      // Leaving the chart, not the plot, hides the tip, so the pointer can
      // move onto the tip without losing it (WCAG 1.4.13).
      onPointerLeave={() => setTipIndex(null)}
      className={cn(
        "relative m-0 grid gap-x-2",
        // The mockup's small chart: ticks in 36px, the plot 12px short of the right.
        small ? "grid-cols-[auto_1fr] pt-2.5 pr-3" : "grid-cols-[48px_1fr]",
        className,
      )}
    >
      <div
        aria-hidden="true"
        data-axis="y"
        className={cn(
          "relative text-right text-subtle-foreground leading-4",
          small ? "h-27 w-9 text-2xs" : "h-40 text-caption tabular-nums",
        )}
      >
        {ticks.map((tick, index) => (
          // Ticks can repeat once rounded ("$0" twice), so the place is the key.
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={index}
            // Centred on its grid line, not spread between the label heights;
            // one wider than the column runs left instead of wrapping.
            className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
            style={{ top: `${(index / (ticks.length - 1)) * 100}%` }}
          >
            {tick}
          </span>
        ))}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move focus between the bars inside; the bars are the controls. */}
      <div
        data-slot="bar-chart-plot"
        onKeyDown={move}
        // Bars on a phone are narrower than a 24px target (WCAG 2.5.8), so the
        // whole plot is the one pointer target and the pointer's x picks the
        // bar, as on a slider track; the bar buttons are for the keyboard and
        // assistive tech. A horizontal drag scrubs, a vertical one scrolls.
        onPointerMove={point}
        onPointerDown={point}
        className={cn(
          "relative flex cursor-pointer touch-pan-y items-end border-border-strong border-b bg-[linear-gradient(var(--werft-chart-grid)_1px,transparent_1px)]",
          small ? PLOT_HEIGHT.small : cn(PLOT_HEIGHT.full, "gap-0.5"),
        )}
        style={{ backgroundSize: `100% ${100 / (ticks.length - 1)}%` }}
      >
        {data.map((datum, index) => {
          const text = formatTip(datum);
          return (
            <button
              key={datum.x}
              ref={(element) => {
                bars.current[index] = element;
              }}
              type="button"
              aria-label={text}
              tabIndex={index === current ? 0 : -1}
              data-active={index === tipIndex || undefined}
              data-partial={datum.partial || undefined}
              onFocus={() => {
                setFocusIndex(index);
                setTipIndex(index);
              }}
              onBlur={() => setTipIndex(null)}
              className={cn(
                "group pointer-events-none flex h-full min-w-0 flex-1 items-end border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
                // The mockup's small bar: its band less 2px, 24px at most, centred.
                small && "px-px",
              )}
            >
              {datum.segments ? (
                // The hues name the parts, so the bar pointed at only fades.
                <span
                  data-slot="bar-chart-stack"
                  className={cn(
                    "relative mx-auto flex w-full flex-col-reverse overflow-hidden rounded-t-[4px] group-data-active:opacity-80",
                    small && "max-w-6",
                  )}
                  style={{ height: height(datum.y) }}
                >
                  {datum.y > 0 ? stack(datum.segments, datum.y) : null}
                  {datum.partial && datum.y > 0 ? (
                    // One layer over the whole bar, so the parts keep their hues.
                    <span
                      aria-hidden="true"
                      data-slot="bar-chart-hatch"
                      className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(135deg,var(--werft-chart-hatch)_0_2px,transparent_2px_6px)]"
                    />
                  ) : null}
                </span>
              ) : (
                <span
                  className={cn(
                    "block w-full rounded-t-[4px] group-data-active:[--werft-chart-mark:var(--werft-chart-mark-active)]",
                    small && "mx-auto max-w-6",
                    datum.partial ? HATCH : "bg-chart-mark",
                  )}
                  style={{ height: height(datum.y) }}
                />
              )}
            </button>
          );
        })}
      </div>
      {xAxis}
      {/* The bar's own name says the same, so the tip is not read twice.
          A stacked bar's tip puts each part on a line of its own. */}
      <div
        ref={tip}
        aria-hidden="true"
        hidden={tipDatum === undefined}
        data-slot="bar-chart-tip"
        className="absolute -top-2 left-(--tip-left) z-2 whitespace-pre rounded-card bg-surface px-3 py-2 text-caption leading-4 shadow-pop"
        style={{ "--tip-left": `${tipLeft}px` } as CSSProperties}
      >
        {tipDatum ? formatTip(tipDatum) : null}
      </div>
    </figure>
  );
}

export interface BarChartLegendProps {
  readonly items: readonly {
    readonly label: string;
    readonly partial?: boolean | undefined;
    /** A stacked part's hue; otherwise the one series' mark. */
    readonly series?: BarChartSeries | undefined;
  }[];
  readonly className?: string | undefined;
}

/** The swatches that tell a solid bar from a hatched one, or name each part. */
export function BarChartLegend({
  items,
  className,
}: BarChartLegendProps): JSX.Element {
  return (
    <div
      data-slot="bar-chart-legend"
      className={cn(
        "flex flex-wrap gap-4 text-caption text-muted-foreground leading-4",
        className,
      )}
    >
      {items.map((item) => (
        <span
          // Two names can share a label; a series is one swatch.
          key={item.series ?? item.label}
          className="inline-flex min-w-0 max-w-full items-center gap-2"
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-3 flex-none rounded-[4px]",
              item.series
                ? SERIES_FILL[item.series]
                : item.partial
                  ? HATCH
                  : "bg-chart-mark",
            )}
          />
          <span className="min-w-0 truncate">{item.label}</span>
        </span>
      ))}
    </div>
  );
}
