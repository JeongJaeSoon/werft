/** A hue of a chart split by name: the five largest, then the grey rest. */
export type BarChartSeries = 1 | 2 | 3 | 4 | 5 | "rest";

/** Each hue's fill, for a bar or a swatch beside a name. */
export const SERIES_FILL: Record<BarChartSeries, string> = {
  1: "bg-series-1",
  2: "bg-series-2",
  3: "bg-series-3",
  4: "bg-series-4",
  5: "bg-series-5",
  rest: "bg-series-rest",
};
