import type { UsageSeriesResponse } from "@werft-ai/contracts";
import {
  BarChart,
  type BarChartSegment,
  type BarChartSeries,
  PHONE_QUERY,
  useMediaQuery,
} from "@werft-ai/ui";
import type { JSX } from "react";

import { useWerft } from "../../provider.tsx";
import {
  type CostWords,
  costWithUnknownPrice,
  type OperationsFormat,
  type UsageTrendMessages,
} from "./messages.ts";
import {
  USAGE_COST_TREND_MESSAGES,
  type UsageCostTrendMessages,
} from "./usage-cost-trend-messages.ts";
import { spentOn } from "./usage-kpis.tsx";
import {
  axisNumber,
  axisScale,
  dollarTick,
  hourLabel,
  monthDay,
} from "./usage-trend.tsx";

type Series = UsageSeriesResponse;
type Bucket = Series["buckets"][number];
type Unit = NonNullable<Series["bucket"]>;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** One bar: a bucket, or some put together. */
export interface UsageRow {
  readonly key: string;
  /** "12/3", "12/3–12/9" or "13:00". */
  readonly label: string;
  /** Shorter, for under a phone's bar: "12/3~". */
  readonly tick: string;
  readonly from: string;
  readonly to: string;
  readonly days: number;
  readonly sessions: number;
  /** The top names' shares in their order, then every other's. */
  readonly parts: readonly number[];
  readonly rest: number;
  readonly total: number;
  /** The calls of unknown price beside each amount above; none of them in it. */
  readonly unknown: {
    readonly parts: readonly number[];
    readonly rest: number;
    readonly total: number;
  };
  /** Its time is not over. */
  readonly open: boolean;
  /** It holds less than the others: the period cut it. */
  readonly short: boolean;
  /** Some of its cost has not been reported. */
  readonly unreported: boolean;
}

/** The sessions' and the conversations' calls of unknown price together. */
const unknownCallsOf = (
  part:
    | Pick<Bucket, "unknown_price" | "conversation_unknown_price">
    | undefined,
): number =>
  (part?.unknown_price?.call_count ?? 0) +
  (part?.conversation_unknown_price?.call_count ?? 0);

const span = (from: string, to: string) =>
  from === to ? from : `${from}–${to}`;

/** A span as a tick says it: "11/17–18", the month once when it is the same. */
function tickSpan(from: string, to: string): string {
  const [month] = from.split("/");
  return span(
    from,
    from !== to && to.startsWith(`${month}/`)
      ? to.slice(`${month}/`.length)
      : to,
  );
}

function endOf(bucket: Bucket, unit: Unit): number {
  if (bucket.until) return Date.parse(bucket.until);
  return unit === "hour" && bucket.since
    ? Date.parse(bucket.since) + HOUR_MS
    : Date.parse(bucket.date) + (bucket.days ?? 1) * DAY_MS;
}

/**
 * The series' buckets as rows, by default each one's whole cost split into
 * the period's top names and the rest; with `pick`, one other figure.
 */
export function usageRows(
  series: Series,
  pick?: (bucket: Bucket) => number,
): UsageRow[] {
  const unit = series.bucket ?? "day";
  const read = Date.parse(series.refreshed_at);
  const names = series.top ?? [];
  return series.buckets.map((bucket) => {
    const days = bucket.days ?? 1;
    const hour = unit === "hour" && bucket.since;
    const from = hour ? hourLabel(hour) : monthDay(bucket.date);
    const to = hour
      ? from
      : monthDay(
          new Date(Date.parse(bucket.date) + (days - 1) * DAY_MS).toISOString(),
        );
    const parts = pick
      ? []
      : names.map((_, index) => Number(bucket.top?.[index]?.cost_usd ?? 0));
    // Without names the whole bucket is one part, the rest.
    const rest = pick
      ? pick(bucket)
      : Number(
          bucket.rest_cost_usd ?? (names.length === 0 ? spentOn(bucket) : 0),
        );
    const unknownParts = parts.map((_, index) =>
      unknownCallsOf(bucket.top?.[index]),
    );
    const unknown = pick ? 0 : unknownCallsOf(bucket);
    const short = unit === "week" && days < 7;
    return {
      key: bucket.since ?? bucket.date,
      label: span(from, to),
      tick: unit === "week" && !short ? `${from}~` : tickSpan(from, to),
      from,
      to,
      days,
      sessions: bucket.session_count,
      parts,
      rest,
      total: parts.reduce((sum, part) => sum + part, rest),
      unknown: {
        parts: unknownParts,
        rest: unknownParts.reduce((left, calls) => left - calls, unknown),
        total: unknown,
      },
      open: endOf(bucket, unit) > read,
      short,
      unreported:
        !pick && !(bucket.cost_complete && bucket.conversation_cost_complete),
    };
  });
}

/**
 * How many buckets one of a phone's bars holds, so that each can carry its
 * amount: three hours, a day while they are few, seven days, two weeks.
 */
export function pieceSize(unit: Unit, count: number): number {
  if (unit === "hour") return 3;
  if (unit === "week") return count > 6 ? 2 : 1;
  return count > 8 ? 7 : 1;
}

/**
 * Rows put together in pieces counted back from the last, so every piece
 * holds the same weekdays; what is left at the start is a shorter one.
 */
export function groupRows(rows: readonly UsageRow[], size: number): UsageRow[] {
  if (size <= 1) return [...rows];
  const groups: UsageRow[] = [];
  for (let end = rows.length; end > 0; end -= size) {
    const piece = rows.slice(Math.max(0, end - size), end);
    const [first, last] = [piece[0], piece.at(-1)];
    if (!first || !last) continue;
    const sum = (pick: (row: UsageRow) => number) =>
      piece.reduce((all, row) => all + pick(row), 0);
    const short = piece.length < size || piece.some((row) => row.short);
    const hours = first.from.includes(":");
    groups.unshift({
      key: first.key,
      label: span(first.from, last.to),
      tick: hours
        ? first.from
        : short
          ? tickSpan(first.from, last.to)
          : `${first.from}~`,
      from: first.from,
      to: last.to,
      days: sum((row) => row.days),
      sessions: sum((row) => row.sessions),
      parts: first.parts.map((_, index) => sum((row) => row.parts[index] ?? 0)),
      rest: sum((row) => row.rest),
      total: sum((row) => row.total),
      unknown: {
        parts: first.parts.map((_, index) =>
          sum((row) => row.unknown.parts[index] ?? 0),
        ),
        rest: sum((row) => row.unknown.rest),
        total: sum((row) => row.unknown.total),
      },
      open: last.open,
      short,
      unreported: piece.some((row) => row.unreported),
    });
  }
  return groups;
}

/** The period's cost: the sessions' and the conversation calls'. */
export function usageCosts(series: Series | undefined) {
  const sum = (pick: (bucket: Bucket) => number) =>
    (series?.buckets ?? []).reduce((all, bucket) => all + pick(bucket), 0);
  const sessions = sum((bucket) => Number(bucket.cost_usd));
  const conversations = sum((bucket) => Number(bucket.conversation_cost_usd));
  // The sessions' are told for the period too, by an API from before the
  // buckets' own; the conversations' only by the buckets.
  const ofSessions = {
    call_count: series?.unknown_price?.call_count ?? 0,
    token_count: series?.unknown_price?.token_count ?? 0,
  };
  const ofTalk = {
    call_count: sum((b) => b.conversation_unknown_price?.call_count ?? 0),
    token_count: sum((b) => b.conversation_unknown_price?.token_count ?? 0),
  };
  return {
    sessions,
    conversations,
    total: sessions + conversations,
    count: sum((bucket) => bucket.session_count),
    /** The calls of unknown price beside each amount above. */
    unknown: {
      sessions: ofSessions,
      conversations: ofTalk,
      total: {
        call_count: ofSessions.call_count + ofTalk.call_count,
        token_count: ofSessions.token_count + ofTalk.token_count,
      },
    },
  };
}

/** What one hour, day or week holds on average; a cut week counts its days. */
export function averageOf(
  rows: readonly UsageRow[],
  unit: Unit,
  total: number,
): number {
  const units =
    unit === "week"
      ? rows.reduce((sum, row) => sum + row.days, 0) / 7
      : rows.length;
  return units === 0 ? 0 : total / units;
}

const HOUR_S = 3600;

/** How a chart words what it counts. */
export interface UsageMeasure {
  /** `unknownCalls`: a cost's calls of unknown price, not in the value. */
  readonly text: (value: number, unknownCalls?: number) => string;
  readonly tick: (value: number, step: number) => string;
  /** Over a phone's bar. */
  readonly short: (value: number) => string;
  /** An average, which counts no whole things. */
  readonly mean: (value: number) => string;
  /** What one tick step counts in. */
  readonly unit: number;
  readonly whole: boolean;
}

export const costMeasure = (words: CostWords): UsageMeasure => ({
  text: (value, unknownCalls = 0) =>
    costWithUnknownPrice(words, value, unknownCalls),
  tick: dollarTick,
  short: (value) => `$${axisNumber(value, value >= 100 ? 1 : 0.1)}`,
  mean: words.format.usd,
  unit: 1,
  whole: false,
});

export const sessionMeasure = (format: OperationsFormat): UsageMeasure => ({
  text: format.count,
  tick: (value) => format.count(value),
  short: (value) => format.count(value),
  mean: (value) => axisNumber(value, 0.1),
  unit: 1,
  whole: true,
});

export const runTimeMeasure = (
  format: OperationsFormat,
  messages: UsageTrendMessages,
): UsageMeasure => ({
  text: format.duration,
  tick: (value, step) =>
    messages.hours(axisNumber(value / HOUR_S, step / HOUR_S)),
  short: (value) => messages.hours(axisNumber(value / HOUR_S, 0.1)),
  mean: format.duration,
  unit: HOUR_S,
  whole: false,
});

export const USAGE_SERIES: readonly BarChartSeries[] = [1, 2, 3, 4, 5];

// A tooltip line keeps to the chart's width on a phone.
const TIP_NAME_MAX = 24;
const clip = (name: string) =>
  name.length > TIP_NAME_MAX ? `${name.slice(0, TIP_NAME_MAX - 1)}…` : name;

/** The last bar's name while its time is not over: "오늘", "최근 7일". */
function nowName(
  messages: UsageCostTrendMessages,
  unit: Unit,
  size: number,
): string {
  if (unit === "hour") return messages.now.hour;
  if (unit === "week")
    return size > 1 ? messages.now.fortnight : messages.now.week;
  return size > 1 ? messages.now.week : messages.now.day;
}

export interface UsageBarsProps {
  readonly rows: readonly UsageRow[];
  readonly unit: Unit;
  /** Names the chart: what is counted and over which period. */
  readonly label: string;
  readonly measure: UsageMeasure;
  /** The names of `parts`, then of the rest; without them one hue. */
  readonly names?: readonly string[] | undefined;
  readonly picked?: BarChartSeries | undefined;
  readonly average?: number | undefined;
  readonly tall?: boolean | undefined;
  /** Beside other parts of a page, not a page's own chart. */
  readonly small?: boolean | undefined;
  /** Few bars with their amounts, as on a phone, whatever the width. */
  readonly few?: boolean | undefined;
  /** The last bar's date even while it is counted, where the page has no other. */
  readonly dated?: boolean | undefined;
  /** More of a bar, after its amount in its tooltip. */
  readonly detail?: ((row: UsageRow) => string) | undefined;
  /** How many rows a bar holds, where the caller has put them together. */
  readonly pieces?: number | undefined;
  /** Presses a bar: see `pickIn` for what it is called with. */
  readonly onPick?: ((pick: string) => void) | undefined;
  /** As on `BarChart`: the pressed bar's key, null while none is. */
  readonly pickedBar?: string | null | undefined;
}

/** After the first bucket's key, when a pick is a bar of several buckets. */
const WHOLE = "~";

/** A day's or a week's key is its first midnight: its date says as much. */
const bucketId = (row: UsageRow) => row.key.replace(/T00:00:00\.000Z$/, "");

/**
 * A pressed bar as an address holds it: a bucket's key, "2026-12-08", or a
 * bar of several, "2026-12-03~". Undefined once the period has no such bucket.
 */
export function pickIn(
  rows: readonly UsageRow[],
  size: number,
  pick: string | undefined,
) {
  const whole = pick?.endsWith(WHOLE) ?? false;
  const key = whole ? pick?.slice(0, -WHOLE.length) : pick;
  const at = rows.findIndex((row) => bucketId(row) === key);
  if (at < 0) return undefined;
  // `groupRows` counts its pieces back from the last row.
  const end = rows.length - Math.floor((rows.length - 1 - at) / size) * size;
  const inside = rows.slice(Math.max(0, end - size), end);
  const [piece] = groupRows(inside, size);
  if (!piece) return undefined;
  return {
    piece,
    /** The buckets the bar holds. */
    inside,
    /** The one bucket picked in it, if one is. */
    bucket: whole || inside.length === 1 ? undefined : rows[at],
  };
}

/** The pick of a bar that holds `size` buckets. */
export const pickOf = (row: UsageRow, size: number) =>
  size > 1 ? `${bucketId(row)}${WHOLE}` : bucketId(row);

/**
 * A period's bars, the one still being counted hatched. On a phone thirty
 * bars read as a texture: there they become a few with their amounts.
 */
export function UsageBars({
  rows,
  unit,
  label,
  measure,
  names,
  picked,
  average,
  tall,
  small,
  few,
  dated = false,
  detail,
  pieces,
  onPick,
  pickedBar,
}: UsageBarsProps): JSX.Element {
  const { locale } = useWerft();
  const messages = USAGE_COST_TREND_MESSAGES[locale];
  const phone = useMediaQuery(PHONE_QUERY, false);
  const labelled = few ?? phone;
  const size = pieces ?? (labelled ? pieceSize(unit, rows.length) : 1);
  const shown = groupRows(rows, size);
  const byKey = new Map(shown.map((row) => [row.key, row]));
  const last = shown.at(-1);
  const peak = Math.max(0, ...shown.map((row) => row.total));
  const { step, intervals } = axisScale(peak / measure.unit, measure.whole);
  const top = step * intervals * measure.unit;
  const segments = (row: UsageRow): BarChartSegment[] => [
    ...row.parts.map((value, index) => ({
      value,
      series: USAGE_SERIES[index] ?? ("rest" as const),
    })),
    { value: row.rest, series: "rest" },
  ];
  const tip = (row: UsageRow) => {
    const amounts = [...row.parts, row.rest];
    const unknown = [...row.unknown.parts, row.unknown.rest];
    return [
      [
        row.label,
        measure.text(row.total, row.unknown.total),
        ...(detail ? [detail(row)] : []),
        ...(row.open ? [messages.counting] : []),
        ...(row.unreported ? [messages.partial] : []),
      ].join(" · "),
      // One name is the total again.
      ...((names?.length ?? 0) > 1
        ? (names ?? []).flatMap((name, index) => {
            const value = amounts[index] ?? 0;
            const calls = unknown[index] ?? 0;
            return value > 0 || calls > 0
              ? [`${clip(name)} ${measure.text(value, calls)}`]
              : [];
          })
        : []),
    ].join("\n");
  };
  return (
    <BarChart
      label={label}
      tall={tall}
      small={small}
      average={labelled ? undefined : average}
      picked={picked}
      data={shown.map((row) => ({
        x: row.key,
        y: row.total,
        partial: row.open || row.short || row.unreported,
        ...(names ? { segments: segments(row) } : {}),
      }))}
      yMax={top}
      yIntervals={intervals}
      formatX={(x) => {
        const row = byKey.get(x);
        if (!row) return x;
        if (row === last && row.open && !(dated && size === 1))
          return nowName(messages, unit, size);
        return labelled ? row.tick : row.label;
      }}
      formatY={(value) => measure.tick(value, step * measure.unit)}
      formatValue={labelled ? measure.short : undefined}
      formatTip={(datum) => {
        const row = byKey.get(datum.x);
        return row ? tip(row) : datum.x;
      }}
      onPick={
        onPick
          ? (x) => {
              const row = byKey.get(x);
              if (row) onPick(pickOf(row, size));
            }
          : undefined
      }
      pickedBar={pickedBar}
    />
  );
}

/** What the hatched bars mean, once under a card; nothing without one. */
export function hatchNote(
  rows: readonly UsageRow[],
  messages: UsageCostTrendMessages,
): string | undefined {
  if (rows.some((row) => row.unreported)) return messages.hatchUnreported;
  return rows.some((row) => row.open || row.short) ? messages.hatch : undefined;
}
