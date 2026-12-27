// The metric families as OTLP metrics: the same samples /metrics renders, in
// the shape the receiver counts by. What was told last is the caller's to
// keep, so that another api process goes on from it.
import type {
  OtlpHistogram,
  OtlpMetric,
  OtlpPoint,
  OtlpTemporality,
} from "@werft-ai/observability";
import type { Family } from "./families.ts";
import { OTEL_METRICS } from "./otel-names.ts";

/**
 * The totals as they were last told. `families` are the ones there were
 * then: a family a release adds has a past nobody told, which is not what
 * was added since.
 */
export type MetricTotals = {
  readonly atMs: number;
  readonly families: readonly string[];
  /** By series: a counter's one total; a histogram's sum, then its counts. */
  readonly series: Readonly<Record<string, readonly number[]>>;
};

type Series = {
  labels: Record<string, string>;
  /** Total, or sum followed by the count of each bucket alone. */
  numbers: number[];
  bounds: number[];
};

const seriesKey = (family: string, labels: Record<string, string>) =>
  `${family}${JSON.stringify(Object.entries(labels).sort())}`;

/** A counter's samples, or a histogram's put back together from its suffixes. */
function seriesOf(family: Family): Map<string, Series> {
  const all = new Map<string, Series>();
  if (family.type === "counter") {
    for (const { labels, value } of family.samples) {
      all.set(seriesKey(family.name, labels), {
        labels,
        numbers: [Number(value)],
        bounds: [],
      });
    }
    return all;
  }
  const upTo = new Map<string, number>();
  for (const { labels: given, suffix, value } of family.samples) {
    const { le, ...labels } = given;
    const key = seriesKey(family.name, labels);
    const one = all.get(key) ?? { labels, numbers: [0], bounds: [] };
    all.set(key, one);
    if (suffix === "_sum") one.numbers[0] = Number(value);
    if (suffix !== "_bucket") continue;
    // Rendered buckets count everything up to their bound; OTLP's count
    // their own part.
    one.numbers.push(Number(value) - (upTo.get(key) ?? 0));
    upTo.set(key, Number(value));
    if (le !== "+Inf") one.bounds.push(Number(le));
  }
  return all;
}

const histogramOf = ({
  bounds,
  numbers: [sum = 0, ...counts],
}: Series): OtlpHistogram => ({
  bounds,
  counts,
  sum,
  count: counts.reduce((total, count) => total + count, 0),
});

export function totalsOf(
  families: readonly Family[],
  atMs: number,
): MetricTotals {
  const counted = families.filter(({ type }) => type !== "gauge");
  return {
    atMs,
    families: counted.map(({ name }) => name),
    series: Object.fromEntries(
      counted.flatMap((family) =>
        [...seriesOf(family)].map(([key, { numbers }]) => [key, numbers]),
      ),
    ),
  };
}

/**
 * What was added since `told`, or null when it cannot be said: a family
 * that was not there then, or a total that went down (rows deleted since).
 * A series new in a family that was there began at zero.
 */
function addedSince(
  told: MetricTotals,
  family: Family,
  key: string,
  numbers: readonly number[],
): number[] | null {
  if (!told.families.includes(family.name)) return null;
  const before = told.series[key] ?? numbers.map(() => 0);
  if (before.length !== numbers.length) return null;
  const added = numbers.map((value, at) => value - (before[at] ?? 0));
  return added.some((value) => value < 0) ? null : added;
}

/**
 * The families as metrics at `atMs`.
 *
 * `cumulative` tells the totals, each since `sinceMs`. `delta` tells what
 * was added since `told`, and only that: with nothing told before, counters
 * and histograms are left out and this time only sets where to go on from
 * (`totalsOf`). A series nothing was added to is left out too. Gauges go in
 * either way.
 */
export function otlpMetrics(
  families: readonly Family[],
  options: { atMs: number } & (
    | { temporality: "cumulative"; sinceMs: number }
    | { temporality: "delta"; told: MetricTotals | null }
  ),
): OtlpMetric[] {
  const { atMs } = options;
  const temporality: OtlpTemporality = options.temporality;
  const metrics: OtlpMetric[] = [];
  for (const family of families) {
    const named = {
      ...OTEL_METRICS[family.name],
      description: family.help,
    };
    if (family.type === "gauge") {
      const points = family.samples.map(({ labels, value }) => ({
        attributes: labels,
        startMs: atMs,
        atMs,
        value: Number(value),
      }));
      if (points.length > 0) metrics.push({ ...named, kind: "gauge", points });
      continue;
    }
    const told: { series: Series; startMs: number }[] = [];
    for (const [key, series] of seriesOf(family)) {
      if (options.temporality === "cumulative") {
        told.push({ series, startMs: options.sinceMs });
        continue;
      }
      if (options.told === null) continue;
      const added = addedSince(options.told, family, key, series.numbers);
      if (added === null || added.every((value) => value === 0)) continue;
      told.push({
        series: { ...series, numbers: added },
        startMs: options.told.atMs,
      });
    }
    if (told.length === 0) continue;
    const pointsOf = <T>(value: (series: Series) => T): OtlpPoint<T>[] =>
      told.map(({ series, startMs }) => ({
        attributes: series.labels,
        startMs,
        atMs,
        value: value(series),
      }));
    metrics.push(
      family.type === "counter"
        ? {
            ...named,
            kind: "sum",
            temporality,
            points: pointsOf(({ numbers }) => numbers[0] ?? 0),
          }
        : {
            ...named,
            kind: "histogram",
            temporality,
            points: pointsOf(histogramOf),
          },
    );
  }
  return metrics;
}
