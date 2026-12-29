import { ChartXAxis, cn } from "@werft-ai/ui";
import {
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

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
  const height = tall ? "h-55" : "h-27";
  // Hidden whole: a TrendReader or the card's table says the same values.
  // The same box as a BarChart's of its height.
  return (
    <div
      data-trend="line"
      aria-hidden="true"
      className={cn(
        "grid grid-cols-[auto_1fr] gap-x-2 pt-2.5",
        !tall && "pr-3",
      )}
    >
      <div
        data-axis="y"
        className={cn(
          "relative text-right text-caption text-subtle-foreground leading-4",
          tall ? "w-8" : "w-9",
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

/** One line of what a point is: its hue, its name and its value. */
export interface TrendPart {
  readonly name: string;
  readonly value: string;
  readonly mark?: Pick<TrendSeries, "stroke" | "dash"> | undefined;
}

/**
 * A line chart read as a bar chart is: a line under the pointer or the
 * finger, or moved by the arrow keys, with the values there beside it.
 */
export function TrendReader({
  label,
  count,
  step = 1,
  far = 10,
  at,
  children,
}: {
  /** Names the chart: what is counted and over which period. */
  readonly label: string;
  /** How many points the lines have, from edge to edge. */
  readonly count: number;
  /** How many points an arrow key moves, and Page Up and Page Down. */
  readonly step?: number | undefined;
  readonly far?: number | undefined;
  /** What a point says: when it is, then its parts. */
  readonly at: (index: number) => {
    readonly when: string;
    readonly parts: readonly TrendPart[];
  };
  readonly children: JSX.Element;
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [place, setPlace] = useState({ line: 0, tip: 0, height: 0 });
  const last = Math.max(0, count - 1);
  // A refetch may have left fewer points than the picked one's place.
  const index = picked === null ? null : Math.min(picked, last);
  const plot = () => box.current?.querySelector("svg")?.getBoundingClientRect();

  useLayoutEffect(() => {
    if (index === null) return;
    const all = box.current?.getBoundingClientRect();
    const lines = box.current?.querySelector("svg")?.getBoundingClientRect();
    if (!all || !lines) return;
    const line =
      lines.left - all.left + (last === 0 ? 0.5 : index / last) * lines.width;
    const width = tip.current?.offsetWidth ?? 0;
    // Beside the line, on the side with room, so it covers no value there.
    const right = line + 12 + width <= all.width;
    setPlace({
      line,
      tip: right ? line + 12 : Math.max(0, line - 12 - width),
      height: lines.bottom - all.top,
    });
  }, [index, last]);

  useEffect(() => {
    const page = box.current?.ownerDocument;
    if (index === null || !page) return;
    const away = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setPicked(null);
    };
    page.addEventListener("pointerdown", away);
    return () => page.removeEventListener("pointerdown", away);
  }, [index]);

  const point = (event: PointerEvent<HTMLElement>) => {
    const lines = plot();
    if (!lines || lines.width <= 0) return;
    const share = (event.clientX - lines.left) / lines.width;
    setPicked(Math.round(Math.min(1, Math.max(0, share)) * last));
  };
  const move = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") return setPicked(null);
    const from = index ?? last;
    const to = {
      ArrowLeft: from - step,
      ArrowDown: from - step,
      ArrowRight: from + step,
      ArrowUp: from + step,
      PageUp: from + far,
      PageDown: from - far,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setPicked(Math.min(last, Math.max(0, to)));
  };
  const now = at(index ?? last);
  return (
    <div
      ref={box}
      data-slot="trend-reader"
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={index ?? last}
      aria-valuetext={[
        now.when,
        ...now.parts.map((part) => `${part.name} ${part.value}`),
      ].join(", ")}
      tabIndex={0}
      onPointerMove={point}
      onPointerDown={point}
      onPointerLeave={(event) => {
        // A finger let go leaves too; its values stay until a press elsewhere.
        if (event.pointerType !== "touch") setPicked(null);
      }}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible"))
          setPicked((held) => held ?? last);
      }}
      onBlur={() => setPicked(null)}
      onKeyDown={move}
      className="relative cursor-crosshair touch-pan-y select-none rounded-(--werft-radius-key) focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-4"
    >
      {children}
      {index === null ? null : (
        <>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 w-px bg-muted-foreground"
            style={{ left: place.line, height: Math.max(0, place.height - 10) }}
          />
          <div
            ref={tip}
            aria-hidden="true"
            data-slot="trend-tip"
            className="pointer-events-none absolute top-0 z-2 grid max-w-full rounded-card bg-surface px-3 py-2 text-caption leading-5 shadow-pop"
            style={{ left: place.tip }}
          >
            <span className="font-medium">{now.when}</span>
            {now.parts.map((part, at) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: two agents can share a name
                key={at}
                className="flex min-w-0 items-center gap-2 whitespace-nowrap"
              >
                {part.mark ? <LineKey {...part.mark} /> : null}
                <span className="truncate text-muted-foreground">
                  {part.name}
                </span>
                <span className="ml-auto pl-3 font-medium tabular-nums">
                  {part.value}
                </span>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
