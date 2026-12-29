import {
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { type BarChartSeries, SERIES_FILL } from "../foundations/series.ts";

export { type BarChartSeries, SERIES_FILL };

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

/**
 * A stacked bar's parts, each its share of the bar's height, a line of the
 * card's colour between two. A picked part moves to the foot, where it reads
 * on one line across the bars, and the others go quiet.
 */
function stack(
  segments: readonly BarChartSegment[],
  total: number,
  picked: BarChartSeries | undefined,
): JSX.Element[] {
  return segments
    .filter((segment) => segment.value > 0)
    .sort((a, b) => Number(b.series === picked) - Number(a.series === picked))
    .map((segment) => (
      <span
        key={segment.series}
        data-series={segment.series}
        className={cn(
          "block w-full border-card border-b first:border-b-0",
          SERIES_FILL[segment.series],
          picked !== undefined && segment.series !== picked && "opacity-25",
        )}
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
  /** The x labels under their bars, as many as fit, and the last. */
  readonly formatX: (x: string) => string;
  /** The y ticks, one a grid line; full chart only. */
  readonly formatY?: ((y: number) => string) | undefined;
  /**
   * How many grid steps the y axis has from 0 to `yMax`, so a top picked for
   * whole-number steps keeps them; four by default.
   */
  readonly yIntervals?: number | undefined;
  /**
   * A small card's chart as the mockup draws it: 140px with its labels and
   * 11px axis text.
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
  /** A card-wide chart's height. */
  readonly tall?: boolean | undefined;
  /** A dashed line at this value; the caller says what it is beside the chart. */
  readonly average?: number | undefined;
  /** The one hue to bring out of the stacks; the others go quiet. */
  readonly picked?: BarChartSeries | undefined;
  /**
   * A phone's chart of a few bars: each bar carries its own amount, so there
   * is no y axis, and every bar has its label.
   */
  readonly formatValue?: ((y: number) => string) | undefined;
  /**
   * A summary beside other figures: 64px, no y axis, first and last x labels, no focus.
   * The label is then the only text a screen reader gets, so it should say
   * the period, the total and the busiest day.
   */
  readonly compact?: boolean | undefined;
  /** Presses a bar, by its `x`: a pointer anywhere over it, or Enter and Space. */
  readonly onPick?: ((x: string) => void) | undefined;
  /**
   * The pressed bar's `x`, null while none is. Left out, a press opens a
   * dialog about the bar rather than holding it down.
   */
  readonly pickedBar?: string | null | undefined;
  readonly className?: string | undefined;
}

// A full plot is 160px, a small one 108 under 10px for its top tick; a
// compact one 64px with a grid line every 16. A full plot's grid lines are
// one a y step.
const PLOT_HEIGHT = {
  tall: "h-55",
  full: "h-40",
  small: "h-27",
  labelled: "h-35",
  compact: "h-16 bg-size-[100%_16px]",
};

/** Every `step`th index counted back from the last, which always has one. */
function everyStep(count: number, step: number): number[] {
  const picked: number[] = [];
  for (let index = count - 1; index >= 0; index -= step) picked.unshift(index);
  return picked;
}

// The room a label takes on a plot, so a card-wide chart names more days
// than a small one.
const LABEL_ROOM = 64;
// Before the plot is laid out.
const LABELS_UNSEEN = 4;
// A 12px Geist axis character's width, a little over what it draws: "1",
// "/" and ":" are narrow, the other figures and "–" about 7px. And the least
// room left between two labels.
const NARROW = new Map([
  ["1", 5],
  ["/", 4.6],
  [":", 3.4],
  [".", 3.4],
]);
// Hangul, kana and Han take the whole 12px.
const WIDE = /[\u3000-\u9fff\uac00-\ud7a3]/;
const labelWidth = (label: string) =>
  [...label].reduce(
    (sum, char) => sum + (NARROW.get(char) ?? (WIDE.test(char) ? 12 : 7)),
    0,
  );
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
 * The last label, and the ones before it an even step apart, one for each
 * LABEL_ROOM of the plot at most. While two would come within LABEL_GAP on a
 * plot `plot` px wide, the step grows.
 */
export function fittedLabelIndexes(
  labels: readonly string[],
  place: XAxisPlace,
  plot: number,
): number[] {
  const count = labels.length;
  const most =
    plot <= 0 ? LABELS_UNSEEN : Math.max(2, Math.floor(plot / LABEL_ROOM));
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
 * A chart's x labels, as many as fit the plot's measured width. It
 * sits in the plot's grid column, so its width is the plot's.
 */
export function ChartXAxis({
  labels,
  place,
  open = false,
}: {
  readonly labels: readonly string[];
  readonly place: XAxisPlace;
  /** The last label's time is not over: it stands out. */
  readonly open?: boolean | undefined;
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
      className="relative col-start-2 h-5.5 text-caption text-subtle-foreground leading-4"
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
            className={cn(
              "absolute top-1 whitespace-nowrap",
              open && index === labels.length - 1 && OPEN_LABEL,
            )}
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

// A bar takes two thirds of its band and stops growing at 28px.
const BAR_WIDTH = "w-[68%] max-w-7 rounded-t-[6px]";
const OPEN_LABEL = "font-semibold text-foreground";

/** Between labelled bars: just under half a bar, whatever their number. */
const barGap = (count: number) =>
  `${(45 / (count + 0.45 * Math.max(0, count - 1))).toFixed(2)}%`;

/** Stripes of the card's colour over a bar that is not final, whatever its hues. */
const HATCH =
  "bg-[repeating-linear-gradient(135deg,var(--werft-chart-hatch)_0_2px,transparent_2px_6px)]";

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
  tall = false,
  average,
  picked,
  formatValue,
  compact = false,
  onPick,
  pickedBar,
  className,
}: BarChartProps): JSX.Element {
  const peak = Math.max(0, ...data.map((datum) => datum.y));
  const top = formatValue
    ? peak || 1
    : (yMax ?? niceMax(data.map((datum) => datum.y)));
  const height = (y: number) =>
    `${Math.min(100, Math.max(0, (y / top) * 100)).toFixed(1)}%`;
  const first = data[0];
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
                  "block w-full rounded-t-[4px] bg-chart-mark",
                  datum.partial && HATCH,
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
        formatValue ? (
          <div
            aria-hidden="true"
            data-axis="x"
            className="flex h-6 items-end text-caption text-subtle-foreground leading-4"
            style={{ gap: barGap(data.length) }}
          >
            {data.map((datum, index) => (
              <span
                key={datum.x}
                className={cn(
                  "flex min-w-0 flex-1 justify-center whitespace-nowrap",
                  datum.partial && index === data.length - 1 && OPEN_LABEL,
                )}
              >
                {formatX(datum.x)}
              </span>
            ))}
          </div>
        ) : (
          <ChartXAxis
            labels={data.map((datum) => formatX(datum.x))}
            place="band"
            open={last?.partial}
          />
        )
      }
      size={formatValue ? "labelled" : small ? "small" : tall ? "tall" : "full"}
      height={height}
      average={average}
      picked={picked}
      formatValue={formatValue}
      formatTip={formatTip}
      onPick={onPick}
      pickedBar={pickedBar}
      className={className}
    />
  );
}

function FullChart({
  data,
  label,
  ticks,
  xAxis,
  size,
  height,
  average,
  picked,
  formatValue,
  formatTip,
  onPick,
  pickedBar,
  className,
}: {
  readonly data: readonly BarChartDatum[];
  readonly label: string;
  readonly ticks: readonly string[];
  readonly xAxis: JSX.Element;
  readonly size: "tall" | "full" | "small" | "labelled";
  readonly height: (y: number) => string;
  readonly average: number | undefined;
  readonly picked: BarChartSeries | undefined;
  readonly formatValue: ((y: number) => string) | undefined;
  readonly formatTip: (datum: BarChartDatum) => string;
  readonly onPick: ((x: string) => void) | undefined;
  readonly pickedBar: string | null | undefined;
  readonly className?: string | undefined;
}): JSX.Element {
  const small = size === "small";
  const labelled = formatValue !== undefined;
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
    // A finger's tip has no pointer over it to leave: a press elsewhere ends it.
    const away = (event: globalThis.PointerEvent) => {
      if (!figure.current?.contains(event.target as Node)) setTipIndex(null);
    };
    window.addEventListener("keydown", hide);
    window.addEventListener("pointerdown", away);
    return () => {
      window.removeEventListener("keydown", hide);
      window.removeEventListener("pointerdown", away);
    };
  }, [tipIndex]);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const at = Math.floor(
      ((event.clientX - box.left) / box.width) * data.length,
    );
    setTipIndex(Math.min(Math.max(0, at), data.length - 1));
  };
  // A pointer presses the bar whose tip it brought up. The tip may lie over
  // the bars by the time the pointer is let go, so the whole figure listens.
  const press = (event: MouseEvent<HTMLElement>) => {
    // A bar's own button, by key or assistive tech, has its own press.
    if ((event.target as Element).closest("button, [data-axis]")) return;
    if (tipIndex === null || !tipDatum) return;
    // Where the keyboard goes on from, and what a dialog gives focus back to.
    setFocusIndex(tipIndex);
    bars.current[tipIndex]?.focus();
    onPick?.(tipDatum.x);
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
      // A finger leaves as it is lifted, and its tip stays.
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") setTipIndex(null);
      }}
      onClick={onPick ? press : undefined}
      onKeyDown={move}
      className={cn(
        "relative m-0 grid gap-x-2",
        labelled
          ? "grid-cols-1"
          : // A small chart: ticks in 36px, the plot 12px short of the right.
            cn(
              "pt-2.5",
              small ? "grid-cols-[auto_1fr] pr-3" : "grid-cols-[32px_1fr]",
            ),
        className,
      )}
    >
      {labelled ? null : (
        <div
          aria-hidden="true"
          data-axis="y"
          className={cn(
            "relative text-right text-caption text-subtle-foreground tabular-nums leading-4",
            small && "w-9",
            PLOT_HEIGHT[size],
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
      )}
      <div
        data-slot="bar-chart-plot"
        // Bars on a phone are narrower than a 24px target (WCAG 2.5.8), so the
        // whole plot is the one pointer target and the pointer's x picks the
        // bar, as on a slider track; the bar buttons are for the keyboard and
        // assistive tech. A horizontal drag scrubs, a vertical one scrolls.
        onPointerMove={point}
        onPointerDown={point}
        className={cn(
          "relative flex cursor-pointer touch-pan-y items-end",
          PLOT_HEIGHT[size],
          labelled
            ? // Room above the tallest bar for its amount.
              "box-content pt-5"
            : "border-chart-grid border-b bg-[linear-gradient(var(--werft-chart-grid)_1px,transparent_1px)]",
        )}
        style={
          labelled
            ? { gap: barGap(data.length) }
            : { backgroundSize: `100% ${100 / (ticks.length - 1)}%` }
        }
      >
        {average === undefined ? null : (
          <span
            aria-hidden="true"
            data-slot="bar-chart-average"
            className="pointer-events-none absolute inset-x-0 z-1 border-muted-foreground border-t border-dashed"
            style={{ bottom: height(average) }}
          />
        )}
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
              aria-haspopup={
                onPick && pickedBar === undefined ? "dialog" : undefined
              }
              aria-pressed={
                onPick && pickedBar !== undefined
                  ? datum.x === pickedBar
                  : undefined
              }
              onClick={onPick ? () => onPick(datum.x) : undefined}
              onFocus={() => {
                setFocusIndex(index);
                setTipIndex(index);
              }}
              onBlur={() => setTipIndex(null)}
              className={cn(
                "group pointer-events-none relative flex h-full min-w-0 flex-1 items-end border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
              )}
            >
              {formatValue && datum.y > 0 ? (
                <span
                  data-slot="bar-chart-value"
                  className="absolute inset-x-0 mb-1 flex justify-center whitespace-nowrap font-medium text-caption text-foreground tabular-nums leading-4"
                  style={{ bottom: height(datum.y) }}
                >
                  {formatValue(datum.y)}
                </span>
              ) : null}
              <span
                data-slot={datum.segments ? "bar-chart-stack" : undefined}
                className={cn(
                  "relative mx-auto flex flex-col-reverse overflow-hidden",
                  labelled ? "w-full rounded-t-[6px]" : BAR_WIDTH,
                  datum.y > 0 && "min-h-0.5",
                  pickedBar && datum.x !== pickedBar && "opacity-35",
                  datum.segments
                    ? // The hues name the parts, so the bar pointed at only fades.
                      "group-data-active:opacity-80"
                    : "bg-chart-mark group-data-active:bg-chart-mark-active",
                )}
                style={{ height: height(datum.y) }}
              >
                {datum.segments && datum.y > 0
                  ? stack(datum.segments, datum.y, picked)
                  : null}
                {datum.partial && datum.y > 0 ? (
                  // One layer over the whole bar, so the parts keep their hues.
                  <span
                    aria-hidden="true"
                    data-slot="bar-chart-hatch"
                    className={cn(
                      "pointer-events-none absolute inset-0",
                      HATCH,
                    )}
                  />
                ) : null}
              </span>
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
              item.series ? SERIES_FILL[item.series] : "bg-chart-mark",
              item.partial && HATCH,
            )}
          />
          <span className="min-w-0 truncate">{item.label}</span>
        </span>
      ))}
    </div>
  );
}
