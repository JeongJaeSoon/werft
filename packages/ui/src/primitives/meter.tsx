import type { ComponentProps, CSSProperties, JSX } from "react";

import { cn } from "../foundations/cn.ts";
import { type BarChartSeries, SERIES_FILL } from "../foundations/series.ts";

export type MeterProps = Omit<
  ComponentProps<"span">,
  "role" | "children" | "aria-label"
> & {
  readonly value: number;
  /** The value of a full bar; zero or less draws an empty one. */
  readonly max: number;
  /** Names what is measured, e.g. "동시 실행 slot 사용률". */
  readonly label: string;
  /**
   * `inline` is the thin bar under a table cell's text; `share` is the
   * usage screen's one bar, 6px whether its row is nested or not.
   */
  readonly size?: "default" | "inline" | "share" | undefined;
  /** A share close to its limit. */
  readonly tone?: "caution" | undefined;
  /** The hue its name has in the chart beside it. */
  readonly series?: BarChartSeries | undefined;
};

/** A share of a whole as a bar; the figure itself is the text beside it. */
export function Meter({
  value,
  max,
  label,
  size = "default",
  tone,
  series,
  className,
  ...props
}: MeterProps): JSX.Element {
  const limit = Math.max(0, max);
  const now = Math.min(limit, Math.max(0, value));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native <meter> draws its own bar per browser; the track and mark are tokens.
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={now}
      data-slot="meter"
      data-size={size}
      className={cn(
        "block overflow-hidden rounded-(--werft-radius-pill) bg-chart-track",
        { default: "h-2", inline: "h-1", share: "h-(--werft-space-1-5)" }[size],
        className,
      )}
      {...props}
    >
      <span
        data-slot="meter-mark"
        className={cn(
          "block h-full w-(--meter-share) rounded-(--werft-radius-pill)",
          tone === "caution"
            ? "bg-(color:--werft-tone-caution-fg)"
            : series
              ? SERIES_FILL[series]
              : "bg-chart-mark",
        )}
        style={
          {
            "--meter-share": `${limit > 0 ? (now / limit) * 100 : 0}%`,
          } as CSSProperties
        }
      />
    </span>
  );
}
