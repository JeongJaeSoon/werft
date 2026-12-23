import { StatValue, Text } from "@werft-ai/ui";
import { ChartLine } from "lucide-react";
import { type JSX, type ReactNode, useState } from "react";

import type { Locale } from "../../messages/index.ts";
import { useWerft } from "../../provider.tsx";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import { Box, Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import { USAGE_COST_TREND_MESSAGES } from "./usage-cost-trend-messages.ts";
import {
  type ChartOrTable,
  ChartTableSwitch,
  type CostColumn,
  CostTable,
} from "./usage-daily-cost.tsx";
import { dollarAxis, monthDay, TrendLine } from "./usage-trend.tsx";

const DAY_MS = 86_400_000;
const NAMED = 4;

// A line's hue, and the dash that tells it apart without the hue.
const LINES = [
  { series: 1, stroke: "stroke-series-1", dash: undefined },
  { series: 2, stroke: "stroke-series-2", dash: "8 4" },
  { series: 3, stroke: "stroke-series-3", dash: "3 4" },
  { series: 4, stroke: "stroke-series-4", dash: "10 4 2 4" },
  { series: "rest", stroke: "stroke-series-rest", dash: "1 5" },
] as const;

const MESSAGES: Readonly<
  Record<
    Locale,
    {
      readonly title: string;
      readonly chart: (first: string, last: string) => string;
      readonly empty: string;
      readonly note: (zone: string) => string;
    }
  >
> = {
  ko: {
    title: "이번 달 누적",
    chart: (first, last) => `에이전트별 이번 달 누적 비용, ${first}–${last}`,
    empty: "이번 달에 쓴 비용이 없습니다.",
    note: (zone) =>
      `날은 예산과 같은 시간대(${zone})로 나눕니다. 나중에 금액이 고쳐지면 그날에 반영되어 줄이 내려갈 수 있습니다.`,
  },
  en: {
    title: "This month, cumulative",
    chart: (first, last) =>
      `Cumulative cost by agent this month, ${first}–${last}`,
    empty: "Nothing was spent this month.",
    note: (zone) =>
      `Days follow the budget's time zone (${zone}). An amount corrected later counts on the day of the correction, so a line can go down.`,
  },
  ja: {
    title: "今月の累計",
    chart: (first, last) => `エージェント別の今月の累計費用、${first}–${last}`,
    empty: "今月使った費用はありません。",
    note: (zone) =>
      `日付は予算と同じタイムゾーン（${zone}）で区切ります。後から金額が修正されるとその日に反映されるため、線が下がることがあります。`,
  },
};

export interface BudgetTrendAgent {
  readonly id: string;
  readonly name: string;
  /** This month's cost in USD; `days` add up to it. */
  readonly spent: number;
  /** The days with a charge, a corrected one below zero. */
  readonly days: readonly {
    readonly date: string;
    readonly cost_usd: number;
  }[];
}

/** Each day from `from` through `to`, both dates of the budget's calendar. */
function daysThrough(from: string, to: string): string[] {
  const days: string[] = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += DAY_MS)
    days.push(new Date(at).toISOString().slice(0, 10));
  return days;
}

/**
 * What each agent had spent by the end of each day: the four that spent most
 * in the month, then the others as one line.
 */
export function budgetTrend(
  agents: readonly BudgetTrendAgent[],
  from: string,
  to: string,
) {
  // The reader's clock may be behind the server's last charged day.
  const last = agents
    .flatMap((agent) => agent.days.map((day) => day.date))
    .reduce((latest, date) => (date > latest ? date : latest), to);
  const dates = daysThrough(from, last);
  const spenders = agents
    .filter((agent) => agent.days.length > 0)
    .sort((a, b) => b.spent - a.spent);
  const added = (group: readonly BudgetTrendAgent[]) => {
    const byDate = new Map<string, number>();
    for (const day of group.flatMap((agent) => agent.days))
      byDate.set(day.date, (byDate.get(day.date) ?? 0) + day.cost_usd);
    let sum = 0;
    return dates.map((date) => {
      sum += byDate.get(date) ?? 0;
      return sum;
    });
  };
  const rest = spenders.slice(NAMED);
  return {
    dates,
    named: spenders
      .slice(0, NAMED)
      .map((agent) => ({ ...agent, values: added([agent]) })),
    rest: { count: rest.length, values: added(rest) },
  };
}

export interface BudgetTrendCardProps {
  /** Every agent of `GET /v1/agent-budgets`; undefined while they are read. */
  readonly agents: readonly BudgetTrendAgent[] | undefined;
  /** `usage.period_start`, and today in the same zone. */
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
  /** Beside the month's total. */
  readonly description?: ReactNode | undefined;
}

/**
 * Each agent's spend this month added up day by day, as lines or in a table.
 * Past four agents the others are one line.
 */
export function BudgetTrendCard({
  agents,
  from,
  to,
  timeZone,
  description,
}: BudgetTrendCardProps): JSX.Element {
  const { locale } = useWerft();
  const messages = MESSAGES[locale];
  const shared = USAGE_COST_TREND_MESSAGES[locale];
  const { format } = OPERATIONS_MESSAGES[locale];
  const [view, setView] = useState<ChartOrTable>("chart");
  const { dates, named, rest } = budgetTrend(agents ?? [], from, to);
  // The rest comes fifth: there is one only past four named.
  const lines = [
    ...named,
    ...(rest.count > 0
      ? [{ id: "rest", name: shared.rest(rest.count), values: rest.values }]
      : []),
  ].map(({ id, name, values }, index) => ({
    id,
    name,
    values,
    ...(LINES[index] ?? LINES[NAMED]),
  }));
  const label = messages.chart(
    monthDay(dates[0] ?? from),
    monthDay(dates.at(-1) ?? to),
  );
  const total = (agents ?? []).reduce((sum, agent) => sum + agent.spent, 0);
  const labels = dates.map(monthDay);
  return (
    <UsageCard
      card="budget"
      title={messages.title}
      views={
        <ChartTableSwitch view={view} onViewChange={setView} icon={ChartLine} />
      }
    >
      {agents !== undefined && lines.length === 0 ? (
        <p className="m-0 px-4 text-control text-muted-foreground">
          {messages.empty}
        </p>
      ) : view === "chart" ? (
        <div className="flex min-w-0 flex-col gap-3 px-4">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <StatValue className="text-title">
              <Value loading={agents === undefined}>{format.usd(total)}</Value>
            </StatValue>
            <Text as="span" variant="meta">
              {description}
            </Text>
          </div>
          {agents === undefined ? (
            <Box chart height="calc(var(--spacing) * 45)" />
          ) : (
            <>
              <div
                role="img"
                aria-label={[
                  label,
                  ...lines.map(
                    (line) =>
                      `${line.name} ${format.usd(line.values.at(-1) ?? 0)}`,
                  ),
                ].join(". ")}
              >
                <TrendLine
                  tall
                  lines={lines.map((line) => ({
                    ...line,
                    // A correction may take a sum below the axis.
                    values: line.values.map((value) => Math.max(0, value)),
                  }))}
                  labels={labels}
                  {...dollarAxis(
                    Math.max(0, ...lines.flatMap((line) => line.values)),
                  )}
                />
              </div>
              <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-caption text-muted-foreground">
                {lines.map((line) => (
                  <li key={line.id} className="flex min-w-0 items-center gap-2">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 28 2"
                      className="h-0.5 w-7 flex-none"
                    >
                      <path
                        d="M0 1H28"
                        className={line.stroke}
                        strokeWidth={2}
                        strokeDasharray={line.dash}
                      />
                    </svg>
                    <span className="wrap-anywhere">{line.name}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <CostTable
          label={label}
          rows={dates.map((date, index) => ({
            key: date,
            label: labels[index] ?? date,
            days: 1,
            parts: named.map((agent) => agent.values[index] ?? 0),
            rest: rest.values[index] ?? 0,
            total: lines.reduce(
              (sum, line) => sum + (line.values[index] ?? 0),
              0,
            ),
            partial: false,
          }))}
          columns={lines.map(
            (line): CostColumn => ({
              id: line.id,
              name: line.name,
              series: line.series,
            }),
          )}
          valuesOf={(row) => [
            ...row.parts,
            ...(rest.count > 0 ? [row.rest] : []),
          ]}
          week={false}
          loading={agents === undefined}
          messages={shared}
          usd={format.usd}
        />
      )}
      <Text as="p" variant="meta" className="m-0 px-4">
        {messages.note(timeZone)}
      </Text>
    </UsageCard>
  );
}
