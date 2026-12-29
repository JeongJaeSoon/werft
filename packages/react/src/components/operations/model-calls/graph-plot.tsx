import { cn } from "@werft-ai/ui";
import { type JSX, useId } from "react";

import { secondsUnit, shortNumber } from "./format.ts";
import {
  type BarPart,
  measuredRuns,
  mergeThin,
  type Point,
  scaleTop,
  smoothPath,
} from "./graph-shape.ts";
import {
  axisLabels,
  type CallBar,
  type CallFigures,
  type CallRange,
  type CallSpell,
  GRAPH_VIEWS,
} from "./graph-views.ts";
import { useCallsMessages } from "./marks.tsx";
import type { CallsView } from "./messages.ts";

export const PLOT_HEIGHT = 242;
const AXIS_ROOM = 22;
/** What the names of busy times take over the bars. */
const MARKS_ROOM = 34;
/** Narrower than this, a plot has room for fewer words. */
const SMALL = 560;

export interface PlotFrame {
  readonly width: number;
  readonly left: number;
  readonly right: number;
  readonly from: number;
  readonly to: number;
}

export function plotFrame(
  width: number,
  bars: readonly CallBar[],
  rightScale: boolean,
): PlotFrame {
  const side = width < SMALL ? 32 : 44;
  return {
    width,
    left: side,
    right: width - (rightScale ? side : 0),
    from: bars[0]?.from ?? 0,
    to: bars.at(-1)?.to ?? 1,
  };
}

export const xOf = ({ left, right, from, to }: PlotFrame, at: number): number =>
  left + ((at - from) / (to - from)) * (right - left);

/** The bar under a point of the plot; the outer ones hold what is beside them. */
export function barAt(frame: PlotFrame, count: number, x: number): number {
  const width = (frame.right - frame.left) / count;
  const index = Math.floor((x - frame.left) / width);
  return Math.max(0, Math.min(count - 1, index));
}

const roundOne = (value: number) => String(Math.round(value * 100) / 100);

function Bar({
  parts,
  center,
  width,
  base,
  pxPerUnit,
}: {
  readonly parts: readonly BarPart[];
  readonly center: number;
  readonly width: number;
  readonly base: number;
  readonly pxPerUnit: number;
}) {
  const left = center - width / 2;
  const right = left + width;
  let bottom = base;
  return parts.map((part, index) => {
    // The console's charts keep 2px between two pieces and round the last.
    const height = Math.max(1, part.value * pxPerUnit - (index ? 2 : 0));
    const top = bottom - height;
    const round =
      index === parts.length - 1 ? Math.min(4, width / 2, height) : 0;
    const path = `M${left},${bottom}V${top + round}Q${left},${top} ${left + round},${top}H${right - round}Q${right},${top} ${right},${top + round}V${bottom}Z`;
    bottom = top - 2;
    return <path key={part.color} d={path} fill={part.color} />;
  });
}

function LineOf({
  values,
  color,
  dashed,
  center,
  y,
  edged,
}: {
  readonly values: readonly (number | null)[];
  readonly color: string;
  readonly dashed: boolean;
  readonly center: (index: number) => number;
  readonly y: (value: number) => number;
  /** Over bars a line has an edge of the page's colour. */
  readonly edged: boolean;
}) {
  return measuredRuns(values).map((run) => {
    const points = run.map(
      ({ index, value }): Point => [center(index), y(value)],
    );
    const [first] = points;
    if (first === undefined) return null;
    const key = run[0]?.index;
    // One with no neighbour has no line to be on.
    if (points.length === 1) {
      return (
        <circle key={key} cx={first[0]} cy={first[1]} r={2.5} fill={color} />
      );
    }
    const line = {
      d: smoothPath(points),
      fill: "none",
      strokeLinecap: "round",
      strokeLinejoin: "round",
    } as const;
    return (
      <g key={key}>
        {edged ? (
          <path {...line} stroke="var(--werft-color-surface)" strokeWidth={5} />
        ) : null}
        <path
          {...line}
          stroke={color}
          strokeWidth={2}
          strokeDasharray={dashed ? "6 3" : undefined}
        />
      </g>
    );
  });
}

export interface CallPlotProps {
  readonly view: CallsView;
  readonly bars: readonly CallBar[];
  readonly frame: PlotFrame;
  readonly spells: readonly CallSpell[];
  /** What is picked or being dragged; the rest is faint. */
  readonly chosen: CallRange | undefined;
  /** The figures of `chosen`, where it is only a part of one bar. */
  readonly part: CallFigures | undefined;
  readonly hover: number | null;
  /** The time recording began, when it is inside the period. */
  readonly recordedSince: number | undefined;
}

/** The graph's drawing. What it says in words is beside it, in a table. */
export function CallPlot({
  view,
  bars,
  frame,
  spells,
  chosen,
  part,
  hover,
  recordedSince,
}: CallPlotProps): JSX.Element {
  const { locale } = useCallsMessages();
  const id = useId();
  const { bars: piecesOf, lines, unit } = GRAPH_VIEWS[view];
  const { width, left, right } = frame;
  const small = width < SMALL;
  const top = spells.length > 0 ? MARKS_ROOM : 10;
  const base = PLOT_HEIGHT - AXIS_ROOM;
  const tall = base - top;
  const x = (at: number) => xOf(frame, at);
  const slot = (right - left) / Math.max(1, bars.length);
  const center = (index: number) => left + (index + 0.5) * slot;

  const barred = view !== "speed";
  const highest = Math.max(
    0,
    ...bars.map((bar) =>
      piecesOf(bar).reduce((sum, { value }) => sum + value, 0),
    ),
  );
  const lineHighest = Math.max(
    0,
    ...bars.flatMap((bar) => lines.map((line) => line.of(bar) ?? 0)),
  );
  const lineTop =
    unit === "percent" ? 100 : scaleTop(lineHighest * 1.05, false);
  const barTop = barred ? scaleTop(highest, true) : lineTop;
  const lineY = (value: number) => base - (tall * value) / lineTop;
  const measured = lines.some((line) =>
    bars.some((bar) => line.of(bar) !== null),
  );
  const lineUnit = unit === "percent" ? "%" : secondsUnit(locale);
  const empty = highest === 0 && !measured;

  const barWidth = Math.max(2, Math.min(24, slot - 2));
  const draw = (figures: CallFigures, index: number, key: string) => {
    const pieces = piecesOf(figures);
    const parts =
      view === "calls"
        ? [
            ...pieces.slice(0, 1),
            ...mergeThin(pieces.slice(1, -1), tall / barTop),
            ...pieces.slice(-1),
          ]
        : pieces;
    return (
      <Bar
        key={key}
        parts={parts.filter(({ value }) => value > 0)}
        center={center(index)}
        width={barWidth}
        base={base}
        pxPerUnit={tall / barTop}
      />
    );
  };
  const drawnBars = bars.map((bar, index) =>
    draw(bar, index, String(bar.from)),
  );
  const drawnLines = lines.map((line) => (
    <LineOf
      key={line.color}
      values={bars.map(line.of)}
      color={line.color}
      dashed={line.dashed === true}
      center={center}
      y={lineY}
      edged={barred}
    />
  ));
  const inside =
    chosen !== undefined && part !== undefined
      ? bars.findIndex((bar) => bar.from <= chosen.from && chosen.to <= bar.to)
      : -1;

  return (
    <svg
      aria-hidden="true"
      width={width}
      height={PLOT_HEIGHT}
      className="block overflow-visible text-caption [&_text]:fill-(--werft-color-subtle-foreground)"
    >
      <defs>
        <pattern
          id={`${id}before`}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="1.5" height="6" className="fill-border" />
        </pattern>
        {chosen === undefined ? null : (
          <clipPath id={`${id}chosen`}>
            <rect
              x={x(chosen.from)}
              y={0}
              width={Math.max(2, x(chosen.to) - x(chosen.from))}
              height={PLOT_HEIGHT}
            />
          </clipPath>
        )}
      </defs>
      {spells.map((spell) => (
        <rect
          key={`${spell.from} ${spell.model}`}
          x={x(spell.from)}
          y={4}
          width={Math.max(6, x(spell.to) - x(spell.from))}
          height={base - 4}
          fill="var(--werft-tone-attention-bg)"
        />
      ))}
      {[0, 1, 2, 3, 4].map((step) => {
        const y = base - (step * tall) / 4;
        const scaled = (barTop * step) / 4;
        return (
          <g key={step}>
            <line
              x1={left}
              x2={right}
              y1={y}
              y2={y}
              className={step ? "stroke-chart-grid" : "stroke-border-strong"}
            />
            {empty ? null : (
              <text x={left - 8} y={y + 4} textAnchor="end">
                {barred
                  ? shortNumber(scaled)
                  : `${roundOne(scaled)}${lineUnit}`}
              </text>
            )}
            {barred && measured ? (
              <text x={width} y={y + 4} textAnchor="end">
                {`${roundOne((lineTop * step) / 4)}${lineUnit}`}
              </text>
            ) : null}
          </g>
        );
      })}
      {recordedSince === undefined ? null : (
        <>
          <rect
            data-slot="before-records"
            x={left}
            y={top}
            width={x(recordedSince) - left}
            height={tall}
            fill={`url(#${id}before)`}
          />
          <rect
            x={x(recordedSince)}
            y={top}
            width={1}
            height={tall}
            className="fill-border-strong"
          />
        </>
      )}
      {axisLabels(bars, small).map(({ index, text, start }) => (
        <text
          key={index}
          x={start ? left + index * slot : center(index)}
          y={PLOT_HEIGHT - 6}
          textAnchor={start ? "start" : "middle"}
        >
          {text}
        </text>
      ))}
      {hover === null ? null : (
        <line
          x1={center(hover)}
          x2={center(hover)}
          y1={top}
          y2={base}
          className="stroke-border-strong"
        />
      )}
      <g className={cn(chosen && "opacity-30")}>{drawnBars}</g>
      {chosen === undefined ? null : inside >= 0 && part !== undefined ? (
        draw(part, inside, "part")
      ) : (
        <g clipPath={`url(#${id}chosen)`}>{drawnBars}</g>
      )}
      <g className={cn(chosen && "opacity-30")}>{drawnLines}</g>
      {chosen === undefined ? null : (
        <g clipPath={`url(#${id}chosen)`}>{drawnLines}</g>
      )}
      {hover === null
        ? null
        : lines.map((line) => {
            const bar = bars[hover];
            const value = bar === undefined ? null : line.of(bar);
            return value === null ? null : (
              <circle
                key={line.color}
                cx={center(hover)}
                cy={lineY(value)}
                r={4}
                fill={line.color}
                stroke="var(--werft-color-surface)"
                strokeWidth={2}
              />
            );
          })}
      {chosen === undefined ? null : (
        <rect
          data-slot="chosen"
          x={x(chosen.from)}
          y={top}
          width={Math.max(2, x(chosen.to) - x(chosen.from))}
          height={tall}
          className="fill-foreground opacity-8"
        />
      )}
    </svg>
  );
}
