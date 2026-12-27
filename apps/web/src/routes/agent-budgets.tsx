import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  AgentBudgetUsage,
  ListAgentBudgetsResponse,
} from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  AgentFace,
  BudgetTrendCard,
  OPERATIONS_MESSAGES,
  UsageCard,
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
} from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Locale, useI18n } from "../i18n/i18n.tsx";
import {
  BUDGET_STATE,
  budgetPercentOf,
  budgetStateOf,
  splitsSpend,
} from "./agent-detail/budget.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";

type AgentBudgetRow = ListAgentBudgetsResponse["items"][number];

const PAGE = 100;
/** The rows shown before every agent is asked for. */
const SHOWN = 20;
/** Coloured only where an agent has stopped spending the team's budget. */
const STATE_BADGE = {
  ok: "gray",
  own: "amber",
  stop: "red",
  zero: "amber",
} as const satisfies Record<keyof typeof BUDGET_STATE, string>;

/** Every page: the table is ordered by state and the chart adds them all up. */
async function readBudgets(client: ApiClient): Promise<AgentBudgetRow[]> {
  // An agent renamed between two pages can come twice.
  const agents = new Map<string, AgentBudgetRow>();
  let cursor: string | undefined;
  do {
    const page: ListAgentBudgetsResponse = await unwrap(
      client.GET("/v1/agent-budgets", {
        params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
      }),
    );
    for (const agent of page.items) agents.set(agent.agent_id, agent);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return [...agents.values()];
}

const URGENCY = { zero: 0, stop: 1, own: 2, ok: 3 } as const;

/** What needs a look first: no budget, used up, own work stopped, most used. */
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

/**
 * Each agent's monthly budget and what it has spent of it, for the workspace's
 * admins; anyone else is sent to the cost tab.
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
  const read = useQuery({
    queryKey: scopedKey(client, "agent-budgets"),
    queryFn: () => readBudgets(client),
    retry: false,
  });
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
      {usage ? (
        <Text as="p" variant="meta" className="m-0">
          {t("agentBudgets.intro", { percent: usage.agent_stop_percent })}
        </Text>
      ) : null}
      <BudgetTable
        agents={agents}
        month={
          month && {
            ...month,
            label: t("agentBudgets.month", {
              month: dateText(month.today, locale, { month: "long" }),
              day: month.day,
            }),
          }
        }
        split={split}
      />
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
          timeZone={usage.time_zone}
          description={
            split
              ? `${t("budgetSpend.billed")} ${usd(spent - converted)} · ${t("budgetSpend.converted")} ${usd(converted)}`
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

type Month = ReturnType<typeof budgetMonth> & { readonly label: string };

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
      aside={
        <Text as="span" variant="meta">
          {month?.label}
        </Text>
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
                  <TableHead scope="col">{t("agentBudgets.runsOut")}</TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((agent) => (
                <BudgetRow
                  key={agent.agent_id}
                  agent={agent}
                  month={month}
                  split={split}
                  ends={ends}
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
      <Text as="p" variant="meta" className="m-0 px-4">
        {t("agentBudgets.note")}
      </Text>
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
}: {
  readonly agent: AgentBudgetRow;
  readonly month: Month;
  readonly split: boolean;
  /** Some agent uses its budget up this month. */
  readonly ends: boolean;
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
  const date =
    day === null
      ? null
      : dateText(
          `${month.today.slice(0, 8)}${String(day).padStart(2, "0")}`,
          locale,
          { month: "short", day: "numeric" },
        );
  const runsOut = {
    zero: "—",
    stop: t("agentBudgets.runsOut.spent"),
    own: date ?? t("agentBudgets.runsOut.never"),
    ok: date ?? t("agentBudgets.runsOut.never"),
  }[state];
  return (
    <TableRow>
      <TableCell
        lead={<AgentFace agent={{ id: agent.agent_id, name: agent.name }} />}
        summary={[
          [
            `${usd(spent)} / ${usd(limit)}`,
            percent === null ? null : `${percent}%`,
          ],
          [held],
          split
            ? [
                `${t("budgetSpend.billed")} ${usd(billed ?? spent - converted)}`,
                `${t("budgetSpend.converted")} ${usd(converted)}`,
              ]
            : [],
          [
            date === null ? null : t("agentBudgets.runsOut.short", { date }),
            agent.team?.name,
          ],
        ].map((line, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines never move
          <TableFacts key={at} facts={line} />
        ))}
      >
        <Link
          to="/agents/$id"
          params={{ id: agent.agent_id }}
          search={{ tab: "settings" }}
          hash="set-budget"
          className="font-medium text-foreground underline-offset-2 hover:underline"
        >
          {agent.name}
        </Link>
      </TableCell>
      <TableCell className="text-muted-foreground">{team}</TableCell>
      <TableCell variant="numeric">{usd(limit)}</TableCell>
      <TableCell variant="numeric">
        {usd(spent)}
        {held === null ? null : (
          <Text as="span" variant="meta" className="block">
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
            <span className="w-30 flex-none">
              {spent === 0 ? null : (
                <Meter
                  size="share"
                  value={spent}
                  max={limit}
                  label={`${agent.name} ${t("agentBudgets.share")}`}
                  tone={
                    percent >= agent.usage.agent_stop_percent
                      ? "caution"
                      : undefined
                  }
                />
              )}
            </span>
            <span className="tabular-nums">{`${percent}%`}</span>
          </span>
        )}
      </TableCell>
      <TableCell variant="nowrap" keepOnPhone>
        <Badge variant={STATE_BADGE[state]}>{t(BUDGET_STATE[state].key)}</Badge>
      </TableCell>
      {ends ? (
        <TableCell className="text-muted-foreground">{runsOut}</TableCell>
      ) : null}
    </TableRow>
  );
}
