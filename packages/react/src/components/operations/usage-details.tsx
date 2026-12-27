import type {
  UsageBreakdownResponse,
  UsageSeriesResponse,
} from "@werft-ai/contracts";
import { BarChart, cn, SERIES_FILL, StatValue, Text } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { useWerft } from "../../provider.tsx";
import {
  averageOf,
  costMeasure,
  groupRows,
  hatchNote,
  pieceSize,
  runTimeMeasure,
  sessionMeasure,
  UsageBars,
  type UsageMeasure,
  type UsageRow,
  usageCosts,
  usageRows,
} from "./usage-bars.tsx";
import { type CostName, costNames, Swatch } from "./usage-cost-trend.tsx";
import { USAGE_COST_TREND_MESSAGES } from "./usage-cost-trend-messages.ts";
import type { UsageSplit } from "./usage-filters.tsx";
import { unknownPriceNote } from "./usage-kpis.tsx";
import { UsageMeter } from "./usage-meter.tsx";
import { useOperationsMessages } from "./use-messages.ts";

export const USAGE_DETAIL_KINDS = ["cost", "sessions", "runTime"] as const;
export type UsageDetailKind = (typeof USAGE_DETAIL_KINDS)[number];

/** Two weeks at least, so that a weekday's average is of more than one day. */
const WEEKDAYS_FROM = 14;
const NAMES_SHOWN = 6;

export interface UsageDetailsProps {
  readonly kind: UsageDetailKind;
  /** GET /v1/usage/series?bucket=auto&by&top=5. */
  readonly series: UsageSeriesResponse;
  readonly split: UsageSplit;
  readonly restCount?: number | undefined;
  /** The same split's GET /v1/usage/breakdown, for each name's sessions. */
  readonly breakdown?: UsageBreakdownResponse | undefined;
}

function Figure({
  label,
  value,
  note,
}: {
  readonly label: string;
  readonly value: string;
  readonly note?: string | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-description text-muted-foreground">{label}</dt>
      <dd className="m-0">
        <StatValue>{value}</StatValue>
        {note ? (
          <Text variant="meta" className="block">
            {note}
          </Text>
        ) : null}
      </dd>
    </div>
  );
}

function Part({
  title,
  aside,
  children,
}: {
  readonly title: string;
  readonly aside?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="m-0 font-semibold text-control">{title}</h3>
        {aside ? <Text variant="meta">{aside}</Text> : null}
      </div>
      {children}
    </section>
  );
}

/** Each name's own bars under one another, all on the scale of the highest. */
function NameBars({
  names,
  rows,
  measure,
}: {
  readonly names: readonly CostName[];
  readonly rows: readonly UsageRow[];
  readonly measure: UsageMeasure;
}) {
  const share = (row: UsageRow, index: number) =>
    index < row.parts.length ? (row.parts[index] ?? 0) : row.rest;
  const peak = Math.max(
    0,
    ...rows.flatMap((row) => names.map((_, index) => share(row, index))),
  );
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {names.map((name, index) => (
        <li
          key={name.id}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_max-content] items-end gap-3"
        >
          <span className="flex min-w-0 items-center gap-2 text-description">
            <Swatch series={name.series} />
            <span className="truncate" title={name.name}>
              {name.name}
            </span>
          </span>
          <span aria-hidden="true" className="flex h-8 items-end gap-1">
            {rows.map((row) => {
              const value = share(row, index);
              return (
                <span
                  key={row.key}
                  className={cn(
                    "min-w-0 flex-1 rounded-t-xs",
                    value > 0 ? "min-h-0.5" : undefined,
                    SERIES_FILL[name.series],
                  )}
                  style={{ height: `${peak ? (value / peak) * 100 : 0}%` }}
                />
              );
            })}
          </span>
          <span className="min-w-14 text-right font-semibold text-description tabular-nums">
            {measure.text(name.amount)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Monday first, each weekday's average over the period. */
export function weekdayAverages(rows: readonly UsageRow[]): number[] {
  const days: number[][] = Array.from({ length: 7 }, () => []);
  for (const row of rows)
    days[(new Date(row.key).getUTCDay() + 6) % 7]?.push(row.total);
  return days.map((values) =>
    values.length === 0
      ? 0
      : values.reduce((sum, value) => sum + value, 0) / values.length,
  );
}

/**
 * One measure of the period in a side panel: its total, average and busiest
 * bucket, its bars with their amounts, who it was and which weekdays.
 */
export function UsageDetails({
  kind,
  series,
  split,
  restCount,
  breakdown,
}: UsageDetailsProps): JSX.Element {
  const { locale } = useWerft();
  const messages = USAGE_COST_TREND_MESSAGES[locale];
  const words = messages.detail;
  const {
    format,
    messages: trend,
    unknownPrice: unpriced,
  } = useOperationsMessages("usageTrend", undefined);
  const { messages: kpis } = useOperationsMessages("usageKpis", undefined);
  const { messages: filters } = useOperationsMessages(
    "usageFilters",
    undefined,
  );
  const { messages: table } = useOperationsMessages(
    "usageCostTable",
    undefined,
  );
  const measure = {
    cost: costMeasure(format.usd),
    sessions: sessionMeasure(format),
    runTime: runTimeMeasure(format, trend),
  }[kind];
  const rows = usageRows(
    series,
    {
      cost: undefined,
      sessions: (bucket: UsageSeriesResponse["buckets"][number]) =>
        bucket.session_count,
      runTime: (bucket: UsageSeriesResponse["buckets"][number]) =>
        bucket.run_seconds,
    }[kind],
  );
  const unit = series.bucket ?? "day";
  const costs = usageCosts(series);
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  if (total === 0)
    return <p className="m-0 text-muted-foreground">{words.none}</p>;
  const busiest = rows.reduce((a, b) => (b.total > a.total ? b : a));
  const pieces = groupRows(rows, pieceSize(unit, rows.length));
  const names =
    kind === "cost"
      ? costNames(series, rows, messages, table.hiddenAgent, restCount)
      : [];
  const sessions =
    kind === "sessions"
      ? (breakdown?.rows ?? [])
          .filter((row) => row.session_count > 0)
          .sort((a, b) => b.session_count - a.session_count)
      : [];
  const most = sessions[0]?.session_count ?? 0;
  const unpricedNote = unknownPriceNote({
    messages: { ...kpis, tokensNote: "" },
    format,
    unpriced,
    unknownPrice: series.unknown_price,
  });
  const hatch = hatchNote(pieces, messages);
  const title = kind === "cost" ? messages.title : trend[kind];
  return (
    <div className="flex min-w-0 flex-col gap-8 pt-2">
      <div className="flex flex-col gap-3">
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-5">
          <Figure label={words.total} value={measure.text(total)} />
          <Figure
            label={messages.average[unit]}
            value={measure.mean(averageOf(rows, unit, total))}
          />
          <Figure
            label={words.busiest[unit]}
            value={measure.text(busiest.total)}
            note={busiest.label}
          />
          {kind === "sessions" || costs.count === 0 ? null : (
            <Figure
              label={words.perSession}
              value={measure.text(
                (kind === "cost" ? costs.sessions : total) / costs.count,
              )}
              note={
                kind === "cost" && costs.conversations > 0
                  ? messages.withoutTalk
                  : undefined
              }
            />
          )}
        </dl>
        {kind === "cost" && (costs.conversations > 0 || unpricedNote) ? (
          <Text variant="meta">
            {costs.conversations > 0
              ? kpis.costSplit(
                  format.usd(costs.sessions),
                  format.usd(costs.conversations),
                )
              : null}
            {unpricedNote}
          </Text>
        ) : null}
      </div>
      <Part title={title}>
        <UsageBars
          few
          rows={rows}
          unit={unit}
          label={trend.chart(
            title,
            rows.reduce(
              (sum, row) => sum + (unit === "hour" ? 0 : row.days),
              0,
            ) || 1,
            unit,
          )}
          measure={measure}
          {...(kind === "cost"
            ? { names: names.map((name) => name.name) }
            : {})}
        />
        {hatch ? <Text variant="meta">{hatch}</Text> : null}
      </Part>
      {names.length > 1 ? (
        <Part
          title={words.names(filters.splits[split])}
          aside={words.sameScale}
        >
          <NameBars names={names} rows={pieces} measure={measure} />
        </Part>
      ) : null}
      {sessions.length > 1 ? (
        <Part title={words.names(filters.splits[split])}>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {sessions.slice(0, NAMES_SHOWN).map((row) => {
              const name = row.agent_hidden
                ? table.hiddenAgent
                : (row.label ?? row.key ?? messages.noName);
              return (
                <li
                  key={row.key ?? (row.agent_hidden ? "hidden" : "none")}
                  className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_max-content] items-center gap-3 text-description"
                >
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                  <UsageMeter
                    value={row.session_count}
                    max={most}
                    label={name}
                  />
                  <span className="min-w-14 text-right font-semibold tabular-nums">
                    {format.count(row.session_count)}
                  </span>
                </li>
              );
            })}
          </ul>
        </Part>
      ) : null}
      {unit === "day" && rows.length >= WEEKDAYS_FROM ? (
        <Part title={words.weekdays}>
          <BarChart
            label={words.weekdays}
            data={weekdayAverages(rows).map((y, index) => ({
              x: words.weekdayNames[index] ?? String(index),
              y,
            }))}
            formatX={(x) => x}
            formatY={measure.mean}
            formatValue={kind === "sessions" ? measure.mean : measure.short}
          />
        </Part>
      ) : null}
    </div>
  );
}
