import type {
  UsageBreakdownResponse,
  UsageSeriesResponse,
} from "@werft-ai/contracts";
import {
  BarChart,
  Button,
  cn,
  SERIES_FILL,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { X } from "lucide-react";
import { type JSX, type ReactNode, useEffect, useRef } from "react";

import { useWerft } from "../../provider.tsx";
import { COST_CARDS_MESSAGES } from "./cost-cards-messages.ts";
import {
  averageOf,
  costMeasure,
  groupRows,
  hatchNote,
  pickIn,
  pickOf,
  pieceSize,
  runTimeMeasure,
  sessionMeasure,
  UsageBars,
  type UsageMeasure,
  type UsageRow,
  usageCosts,
  usageRows,
} from "./usage-bars.tsx";
import {
  type CostName,
  costNames,
  costShare,
  Swatch,
} from "./usage-cost-trend.tsx";
import {
  USAGE_COST_TREND_MESSAGES,
  type UsageCostTrendMessages,
} from "./usage-cost-trend-messages.ts";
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
  /** The cost's pressed bar, as `pickIn` reads it. */
  readonly pick?: string | undefined;
  /** Without it the bars are only looked at. */
  readonly onPick?: ((pick: string | undefined) => void) | undefined;
  /** Every name with its sessions, tokens and cost, under the names' bars; cost only. */
  readonly names?: ReactNode;
  /** The period's costliest sessions, under a heading of its own; cost only. */
  readonly costliest?: ReactNode;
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

/** A cost, and under it how many calls of unknown price it leaves out. */
function Amount({ of }: { readonly of: CostName }) {
  const { format, unknownPrice } = useOperationsMessages(
    "usageKpis",
    undefined,
  );
  return (
    <span className="flex flex-col items-end text-right">
      <span className="font-semibold tabular-nums">
        {of.amount === 0 && of.unknownCalls > 0
          ? unknownPrice.noAmount
          : format.usd(of.amount)}
      </span>
      {of.unknownCalls > 0 ? (
        <span className="text-caption text-muted-foreground tabular-nums">
          {unknownPrice.calls(format.count(of.unknownCalls))}
        </span>
      ) : null}
    </span>
  );
}

/** Each name's own bars under one another, all on the scale of the highest. */
function NameBars({
  names,
  rows,
}: {
  readonly names: readonly CostName[];
  readonly rows: readonly UsageRow[];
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
          <span className="min-w-14 text-description">
            <Amount of={name} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The pressed bar's own amount, split by name with the largest first. A bar of
 * several days has those days' bars, of which one narrows the split to itself.
 */
function PickedBar({
  picked,
  size,
  names,
  unit,
  measure,
  words,
  onPick,
}: {
  readonly picked: NonNullable<ReturnType<typeof pickIn>>;
  readonly size: number;
  readonly names: readonly CostName[];
  readonly unit: NonNullable<UsageSeriesResponse["bucket"]>;
  readonly measure: UsageMeasure;
  readonly words: UsageCostTrendMessages["detail"];
  readonly onPick: (pick: string | undefined) => void;
}) {
  const { piece, inside, bucket } = picked;
  const row = bucket ?? piece;
  const box = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another bar brings its box back into view.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, [piece.key]);
  const parts = names
    .map((name, index) => ({
      ...name,
      amount: row.parts[index] ?? row.rest,
      unknownCalls: row.unknown.parts[index] ?? row.unknown.rest,
    }))
    .sort((a, b) => b.amount - a.amount);
  return (
    <section
      ref={box}
      aria-label={row.label}
      data-slot="usage-picked"
      className="flex min-w-0 scroll-my-4 flex-col gap-3 rounded-card bg-surface-sunken p-4"
    >
      <div className="flex items-center gap-3">
        <h3 className="m-0 flex-1 font-semibold text-control">{row.label}</h3>
        <span className="text-right font-semibold text-control tabular-nums">
          {measure.text(row.total, row.unknown.total)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={words.unpick}
          title={words.unpick}
          onClick={() => onPick(undefined)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {inside.length > 1 ? (
        <UsageBars
          few
          pieces={1}
          rows={inside}
          unit={unit}
          label={piece.label}
          measure={measure}
          names={names.map((name) => name.name)}
          pickedBar={bucket?.key ?? null}
          onPick={(pick) =>
            onPick(
              bucket && pick === pickOf(bucket, 1) ? pickOf(piece, size) : pick,
            )
          }
        />
      ) : null}
      <ul className="m-0 grid list-none grid-cols-[minmax(0,max-content)_minmax(--spacing(15),1fr)_max-content_max-content] gap-x-3 gap-y-2 p-0 text-description max-sm:grid-cols-[minmax(0,max-content)_minmax(--spacing(10),1fr)_max-content]">
        {parts.map((part) => (
          <li
            key={part.id}
            className="col-span-full grid grid-cols-subgrid items-center"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Swatch series={part.series} />
              <span className="min-w-0 truncate" title={part.name}>
                {part.name}
              </span>
            </span>
            <UsageMeter
              value={part.amount}
              max={row.total}
              label={part.name}
              series={part.series}
            />
            <Amount of={part} />
            <span className="text-right text-muted-foreground tabular-nums max-sm:hidden">
              {costShare(part.amount, row.total, part.unknownCalls)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Monday first, each weekday's average over the period, by default of the totals. */
export function weekdayAverages(
  rows: readonly UsageRow[],
  of: (row: UsageRow) => number = (row) => row.total,
): number[] {
  const days: number[][] = Array.from({ length: 7 }, () => []);
  for (const row of rows)
    days[(new Date(row.key).getUTCDay() + 6) % 7]?.push(of(row));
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
  pick,
  onPick,
  names: nameTable,
  costliest,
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
    cost: costMeasure({ format, unknownPrice: unpriced }),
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
  const ofSessions = kind === "cost" ? costs.unknown.sessions.call_count : 0;
  const ofTalk = costs.unknown.conversations.call_count;
  const talked = costs.conversations > 0 || ofTalk > 0;
  const unknown = kind === "cost" ? costs.unknown.total.call_count : 0;
  // Sessions that cost nothing are still in the names' table.
  if (total === 0 && unknown === 0 && !(kind === "cost" && nameTable))
    return <p className="m-0 text-muted-foreground">{words.none}</p>;
  // Nothing priced: a $0.00 would read as free.
  const known = (
    value: number,
    text: (value: number) => string,
    calls = unknown,
  ) => (value === 0 && calls > 0 ? unpriced.noAmount : text(value));
  const busiest = rows.reduce((a, b) => (b.total > a.total ? b : a));
  const size = pieceSize(unit, rows.length);
  const pieces = groupRows(rows, size);
  const pressable = kind === "cost" ? onPick : undefined;
  const picked = pressable ? pickIn(rows, size, pick) : undefined;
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
    unknownPrice: costs.unknown.total,
    known: total > 0,
  });
  const hatch = hatchNote(pieces, messages);
  const unknownDays = weekdayAverages(rows, (row) => row.unknown.total);
  const title = kind === "cost" ? messages.title : trend[kind];
  return (
    <div className="flex min-w-0 flex-col gap-8 pt-2">
      <div className="flex flex-col gap-3">
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-5">
          <Figure label={words.total} value={known(total, measure.text)} />
          <Figure
            label={messages.average[unit]}
            value={known(averageOf(rows, unit, total), measure.mean)}
          />
          {total === 0 ? null : (
            <Figure
              label={words.busiest[unit]}
              value={measure.text(busiest.total)}
              note={busiest.label}
            />
          )}
          {kind === "sessions" || costs.count === 0 ? null : (
            <Figure
              label={words.perSession}
              value={known(
                (kind === "cost" ? costs.sessions : total) / costs.count,
                measure.text,
                ofSessions,
              )}
              note={
                kind === "cost" && talked ? messages.withoutTalk : undefined
              }
            />
          )}
        </dl>
        {kind === "cost" && (talked || unpricedNote) ? (
          <Text variant="meta">
            {talked
              ? kpis.costSplit(
                  known(costs.sessions, format.usd, ofSessions),
                  known(costs.conversations, format.usd, ofTalk),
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
          {...(pressable
            ? {
                pickedBar: picked?.piece.key ?? null,
                onPick: (next: string) =>
                  pressable(
                    picked && next === pickOf(picked.piece, size)
                      ? undefined
                      : next,
                  ),
              }
            : {})}
        />
        {hatch ? <Text variant="meta">{hatch}</Text> : null}
        {pressable && picked ? (
          <PickedBar
            picked={picked}
            size={size}
            names={names}
            unit={unit}
            measure={measure}
            words={words}
            onPick={pressable}
          />
        ) : null}
      </Part>
      {kind === "cost" && (names.length > 1 || nameTable) ? (
        <Part
          title={words.names(filters.splits[split])}
          aside={names.length > 1 ? words.sameScale : undefined}
        >
          {names.length > 1 ? <NameBars names={names} rows={pieces} /> : null}
          {nameTable ? (
            <div className="mt-2 [--werft-table-line-inset:--spacing(0)] [--werft-table-padding-x:var(--werft-space-4)]">
              {nameTable}
            </div>
          ) : null}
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
            formatTip={({ x, y }) => {
              const calls = unknownDays[words.weekdayNames.indexOf(x)] ?? 0;
              return `${x} · ${y === 0 && calls > 0 ? unpriced.noAmount : measure.mean(y)}`;
            }}
          />
        </Part>
      ) : null}
      {kind === "cost" && costliest ? (
        <Part title={COST_CARDS_MESSAGES[locale].topSessions.title}>
          {costliest}
        </Part>
      ) : null}
    </div>
  );
}
