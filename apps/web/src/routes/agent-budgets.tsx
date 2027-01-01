import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import type { AgentBudgetUsage } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  AgentFace,
  BudgetTrendCard,
  FIGURE_GRID,
  OPERATIONS_MESSAGES,
  UsageCard,
  UsageFigure,
} from "@werft-ai/react/components";
import {
  Badge,
  Button,
  Card,
  ItemCount,
  Meter,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { UsageClock } from "../components/usage-clock.tsx";
import { type Locale, useI18n } from "../i18n/i18n.tsx";
import {
  type AgentBudgetRow,
  agentBudgetsQuery,
} from "./agent-budgets-data.ts";
import {
  BUDGET_NEAR_PERCENT,
  BUDGET_STATE,
  budgetPercentOf,
  budgetStateOf,
  splitsSpend,
} from "./agent-detail/budget.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";

/** The rows shown before every agent is asked for. */
const SHOWN = 20;
/** Wider than a phone, but too narrow beside the menu for every column. */
const SUMMARY_QUERY = "(48rem <= width < 90rem)";
/** The same with billed and converted cost in columns of their own. */
const SUMMARY_SPLIT_QUERY = "(48rem <= width < 96rem)";
/** Coloured only where an agent has stopped spending the team's budget. */
const STATE_BADGE = { stop: "red", zero: "amber" } as const;

const URGENCY = { zero: 0, stop: 1, near: 2, ok: 3 } as const;

/** What needs a look first: no budget, stopped, nearly used up, most used. */
export function byUrgency(agents: readonly AgentBudgetRow[]): AgentBudgetRow[] {
  const share = ({ limit, usage }: AgentBudgetRow) =>
    limit.cost_usd === 0 ? 0 : usage.cost_usd.spent / limit.cost_usd;
  const urgency = ({ limit, usage }: AgentBudgetRow) =>
    URGENCY[budgetStateOf(limit, usage)];
  return [...agents].sort(
    (a, b) =>
      urgency(a) - urgency(b) ||
      share(b) - share(a) ||
      b.usage.cost_usd.spent - a.usage.cost_usd.spent,
  );
}

/** Where `now` is in the budget's month, by its time zone's calendar. */
export function budgetMonth(
  {
    period_start,
    time_zone,
  }: Pick<AgentBudgetUsage, "period_start" | "time_zone">,
  now: Date,
): { readonly today: string; readonly day: number; readonly days: number } {
  const month = period_start.slice(0, 7);
  const days = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0),
  ).getUTCDate();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: time_zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  // An answer from before midnight on the 1st is still about its own month.
  const day =
    today.slice(0, 7) === month
      ? Number(today.slice(8))
      : today > period_start
        ? days
        : 1;
  return { today: `${month}-${String(day).padStart(2, "0")}`, day, days };
}

/**
 * The day of the month the budget is used up on when each day takes what the
 * days so far took on average; null when the month ends first.
 */
export function runsOutOn(
  spent: number,
  limit: number,
  { day, days }: { readonly day: number; readonly days: number },
): number | null {
  if (spent <= 0) return null;
  const at = Math.ceil((limit * day) / spent - 1e-9);
  return at > days ? null : at;
}

const dateText = (
  date: string,
  locale: Locale,
  options: Intl.DateTimeFormatOptions,
) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
    Date.parse(date),
  );

/** A day of the budget's month, "12월 19일". */
const monthDate = (month: Month, day: number, locale: Locale) =>
  dateText(
    `${month.today.slice(0, 8)}${String(day).padStart(2, "0")}`,
    locale,
    { month: "short", day: "numeric" },
  );

/**
 * Each agent's monthly budget and what it has spent of it, for the workspace's
 * owners; anyone else is sent to the cost tab.
 */
export function AgentBudgetsScreen() {
  return useHasPermission(INSTALLATION_READ) ? (
    <Budgets />
  ) : (
    <Navigate to="/operations/usage" replace />
  );
}

function Budgets() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const read = useQuery(agentBudgetsQuery(client));
  if (read.isError && !read.data)
    return (
      <Card className="py-0">
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      </Card>
    );
  const agents = read.data;
  // One account calendar for the installation, so any agent's will do.
  const usage = agents?.[0]?.usage;
  const month = usage && budgetMonth(usage, new Date());
  const sum = (of: (agent: AgentBudgetRow) => number) =>
    (agents ?? []).reduce((total, agent) => total + of(agent), 0);
  const split = agents?.some((agent) => splitsSpend(agent.usage)) ?? false;
  const converted = sum((agent) => agent.usage.cost_usd.converted ?? 0);
  const spent = sum((agent) => agent.usage.cost_usd.spent);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {month ? (
        <UsageClock>
          {t("agentBudgets.month", {
            month: dateText(month.today, locale, { month: "long" }),
            day: month.day,
          })}
        </UsageClock>
      ) : null}
      {agents?.length === 0 ? null : (
        <BudgetFigures agents={agents} month={month} />
      )}
      {usage && month ? (
        <BudgetTrendCard
          agents={agents?.map((agent) => ({
            id: agent.agent_id,
            name: agent.name,
            spent: agent.usage.cost_usd.spent,
            days: agent.days,
          }))}
          from={usage.period_start}
          to={month.today}
          description={
            split
              ? `${t("budgetSpend.billed")} ${usd(spent - converted)} · ${t("budgetSpend.converted")} ${usd(converted)}`
              : undefined
          }
        />
      ) : null}
      <BudgetTable agents={agents} month={month} split={split} />
    </div>
  );
}

type Month = ReturnType<typeof budgetMonth>;

/** How many agents have stopped, or soon will: the table's rows, counted. */
function BudgetFigures({
  agents = [],
  month,
}: {
  readonly agents: readonly AgentBudgetRow[] | undefined;
  /** Undefined while the agents are read. */
  readonly month: Month | undefined;
}) {
  const { t, locale } = useI18n();
  const inState = (...states: readonly (keyof typeof BUDGET_STATE)[]) =>
    agents.filter(({ limit, usage }) =>
      states.includes(budgetStateOf(limit, usage)),
    ).length;
  const ends = agents
    .flatMap((agent) => {
      const day = month ? spentOn(agent, month) : null;
      return day === null ? [] : [{ day, name: agent.name }];
    })
    .sort((a, b) => a.day - b.day);
  const count = (value: number) =>
    month === undefined ? (
      <Skeleton inline decorative width="3ch" height="1lh" />
    ) : (
      value
    );
  const [first] = ends;
  return (
    <div className="@container/figures min-w-0">
      <div className={FIGURE_GRID[3]}>
        <UsageFigure
          label={t(BUDGET_STATE.near.key)}
          value={count(inState("near"))}
          note={t("agentBudgets.near.note")}
        />
        <UsageFigure
          label={t(BUDGET_STATE.stop.key)}
          value={count(inState("stop", "zero"))}
          note={t("agentBudgets.stop.note")}
        />
        <UsageFigure
          label={t("agentBudgets.soon")}
          value={count(ends.length)}
          note={
            month === undefined
              ? undefined
              : first === undefined
                ? t("agentBudgets.soon.none")
                : t("agentBudgets.soon.note", {
                    agent: first.name,
                    date: monthDate(month, first.day, locale),
                  })
          }
        />
      </div>
    </div>
  );
}

function BudgetTable({
  agents,
  month,
  split,
}: {
  readonly agents: readonly AgentBudgetRow[] | undefined;
  readonly month: Month | undefined;
  /** Billed and converted cost in columns of their own. */
  readonly split: boolean;
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  // The columns would cut names and badges here, so each agent keeps the lines
  // a phone gives it.
  const summarized = useMediaQuery(
    split ? SUMMARY_SPLIT_QUERY : SUMMARY_QUERY,
    false,
  );
  const rows = agents && byUrgency(agents);
  const shown = all ? rows : rows?.slice(0, SHOWN);
  // Were every row to say "not this month", the column would tell nothing.
  const ends =
    month !== undefined &&
    (rows ?? []).some(
      (agent) =>
        budgetStateOf(agent.limit, agent.usage) === "stop" ||
        spentOn(agent, month) !== null,
    );
  return (
    <UsageCard
      card="budgets"
      title={
        <>
          {t("agentBudgets.title")}
          <ItemCount count={rows?.length} countLabel={undefined} />
        </>
      }
    >
      {shown === undefined ? (
        <div className="px-4">
          <Skeleton width="60%" label={t("status.loading.title")} />
        </div>
      ) : shown.length === 0 || month === undefined ? (
        <p className="m-0 px-4 text-control text-muted-foreground">
          {t("agentBudgets.empty")}
        </p>
      ) : (
        <TableContainer label={t("agentBudgets.title")}>
          <Table compact stackOnPhone>
            {summarized ? null : (
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t("agentBudgets.agent")}</TableHead>
                  <TableHead scope="col">{t("agentBudgets.team")}</TableHead>
                  <TableHead scope="col" variant="numeric">
                    {t("agentBudgets.budget")}
                  </TableHead>
                  <TableHead scope="col" variant="numeric">
                    {t("agentBudgets.spent")}
                  </TableHead>
                  {split ? (
                    <>
                      <TableHead scope="col" variant="numeric">
                        {t("budgetSpend.billed")}
                      </TableHead>
                      <TableHead scope="col" variant="numeric">
                        {t("budgetSpend.converted")}
                      </TableHead>
                    </>
                  ) : null}
                  <TableHead scope="col">{t("agentBudgets.share")}</TableHead>
                  <TableHead scope="col" variant="nowrap">
                    {t("agentBudgets.state")}
                  </TableHead>
                  {ends ? (
                    <TableHead scope="col">
                      {t("agentBudgets.runsOut")}
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
            )}
            <TableBody>
              {shown.map((agent) => (
                <BudgetRow
                  key={agent.agent_id}
                  agent={agent}
                  month={month}
                  split={split}
                  ends={ends}
                  summarized={summarized}
                />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {rows && shown && shown.length < rows.length ? (
        <div className="px-4">
          <Button variant="outline" size="sm" onClick={() => setAll(true)}>
            {t("agentBudgets.showAll", { count: rows.length })}
          </Button>
        </div>
      ) : null}
      {rows?.[0] ? (
        <Text as="p" variant="meta" className="m-0 px-4">
          {t("agentBudgets.note")}
        </Text>
      ) : null}
      {split ? (
        <Text as="p" variant="meta" className="m-0 px-4">
          {t("budgetSpend.convertedNote")}
        </Text>
      ) : null}
    </UsageCard>
  );
}

/** The day an agent that still has budget uses it up on, if within the month. */
function spentOn({ limit, usage }: AgentBudgetRow, month: Month) {
  const state = budgetStateOf(limit, usage);
  return state === "zero" || state === "stop"
    ? null
    : runsOutOn(usage.cost_usd.spent, limit.cost_usd, month);
}

function BudgetRow({
  agent,
  month,
  split,
  ends,
  summarized,
}: {
  readonly agent: AgentBudgetRow;
  readonly month: Month;
  readonly split: boolean;
  /** Some agent uses its budget up this month. */
  readonly ends: boolean;
  /** Only the name, the lines under it and the state. */
  readonly summarized: boolean;
}) {
  const { t, locale } = useI18n();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const limit = agent.limit.cost_usd;
  const { spent, reserved, billed, converted = 0 } = agent.usage.cost_usd;
  // What the state counts beside what was spent, in no other column.
  const held =
    reserved === 0
      ? null
      : t("agentBudget.spent.reserved", { amount: usd(reserved) });
  const percent = budgetPercentOf(spent, limit);
  const state = budgetStateOf(agent.limit, agent.usage);
  const team = agent.team?.name ?? "—";
  const day = spentOn(agent, month);
  const date = day === null ? null : monthDate(month, day, locale);
  const runsOut = {
    zero: "—",
    stop: t("agentBudgets.runsOut.spent"),
    near: date ?? t("agentBudgets.runsOut.never"),
    ok: date ?? t("agentBudgets.runsOut.never"),
  }[state];
  const face = <AgentFace agent={{ id: agent.agent_id, name: agent.name }} />;
  const name = (
    <Link
      to="/agents/$id"
      params={{ id: agent.agent_id }}
      search={{ tab: "budget" }}
      className="font-medium text-foreground underline-offset-2 hover:underline"
    >
      {agent.name}
    </Link>
  );
  const badge =
    state === "ok" || state === "near" ? null : (
      <Badge variant={STATE_BADGE[state]}>{t(BUDGET_STATE[state].key)}</Badge>
    );
  const lines = [
    [agent.team?.name ?? null],
    [`${usd(spent)} / ${usd(limit)}`, percent === null ? null : `${percent}%`],
    [held],
    split
      ? [
          `${t("budgetSpend.billed")} ${usd(billed ?? spent - converted)}`,
          `${t("budgetSpend.converted")} ${usd(converted)}`,
        ]
      : [],
    [date === null ? null : t("agentBudgets.runsOut.short", { date })],
  ].map((line, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the lines never move
    <TableFacts key={at} facts={line} />
  ));
  if (summarized)
    return (
      <TableRow>
        {/* No width of its own: it takes what the badge leaves, and cuts there. */}
        <TableCell
          className="w-full max-w-0 py-3"
          lead={<span className="flex *:size-8">{face}</span>}
        >
          {name}
          <div
            data-slot="budget-lines"
            className="mt-1 text-description text-subtle-foreground"
          >
            {lines}
          </div>
        </TableCell>
        <TableCell variant="nowrap">{badge}</TableCell>
      </TableRow>
    );
  return (
    <TableRow>
      <TableCell lead={face} summary={lines}>
        {name}
      </TableCell>
      <TableCell className="text-muted-foreground">{team}</TableCell>
      <TableCell variant="numeric">{usd(limit)}</TableCell>
      <TableCell variant="numeric">
        {usd(spent)}
        {held === null ? null : (
          <Text
            as="span"
            variant="meta"
            className="ms-auto block w-32 whitespace-normal"
          >
            {held}
          </Text>
        )}
      </TableCell>
      {split ? (
        <>
          <TableCell variant="numeric">
            {usd(billed ?? spent - converted)}
          </TableCell>
          <TableCell variant="numeric">{usd(converted)}</TableCell>
        </>
      ) : null}
      <TableCell>
        {percent === null ? (
          "—"
        ) : (
          <span className="flex items-center gap-2">
            {/* An empty bar says no more than its 0%. */}
            <span className="w-16 flex-none">
              {spent === 0 ? null : (
                <Meter
                  size="share"
                  value={spent}
                  max={limit}
                  label={`${agent.name} ${t("agentBudgets.share")}`}
                  tone={percent >= BUDGET_NEAR_PERCENT ? "caution" : undefined}
                />
              )}
            </span>
            <span className="tabular-nums">{`${percent}%`}</span>
          </span>
        )}
      </TableCell>
      <TableCell variant="nowrap" keepOnPhone>
        {badge}
      </TableCell>
      {ends ? (
        <TableCell className="text-muted-foreground">
          <span className="block w-28 whitespace-normal">{runsOut}</span>
        </TableCell>
      ) : null}
    </TableRow>
  );
}
