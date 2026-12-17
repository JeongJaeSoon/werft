import type { ListAgentBudgetsResponse } from "@werft-ai/contracts";
import {
  Badge,
  Card,
  cn,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Meter,
  Pagination,
  Section,
} from "@werft-ai/ui";
import { type JSX, type ReactNode, useState } from "react";

import type { AgentBudgetsMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { TABLE_SLOT } from "./table-slots.ts";
import { useOperationsMessages } from "./use-messages.ts";

export type AgentBudget = ListAgentBudgetsResponse["items"][number];

const DAY_MS = 86_400_000;
const PLACEHOLDER_ROWS = 2;
const COLUMNS = 8;
// The design's page of rows.
const PAGE_SIZE = 12;
// The columns a phone keeps: the agent and its state.
const NARROW_KEPT = new Set([0, 6]);

// GridTable's narrowAt={640}, where every column but the agent's and the
// state's drops.
const PHONE_LINE =
  "hidden truncate text-caption [@container(max-width:640px)]:block";

export interface BudgetMonth {
  /** 1 to 12. */
  readonly month: number;
  readonly days: number;
  /** Days of the month begun by today, today counted, at most `days`. */
  readonly elapsed: number;
}

/** The month a budget period starts and how far `today` is into it. */
export function budgetMonth(periodStart: string, today: string): BudgetMonth {
  const start = Date.parse(periodStart);
  const first = new Date(start);
  const month = first.getUTCMonth() + 1;
  const days = new Date(
    Date.UTC(first.getUTCFullYear(), month, 0),
  ).getUTCDate();
  const elapsed = Math.min(
    days,
    Math.max(1, Math.floor((Date.parse(today) - start) / DAY_MS) + 1),
  );
  return { month, days, elapsed };
}

export type AgentBudgetOut =
  | { readonly kind: "day"; readonly month: number; readonly day: number }
  | { readonly kind: "notThisMonth" }
  | { readonly kind: "spentAll" };

/** Stopped, the agent's own work stopped, no budget, within budget. */
export type AgentBudgetState = "stopped" | "ownStopped" | "none" | "ok";

export interface AgentBudgetFigures {
  readonly state: AgentBudgetState;
  /** The fuller part's share, floored; null with neither part set. */
  readonly percent: number | null;
  /** The earlier part's day; null with neither part set. */
  readonly out: AgentBudgetOut | null;
}

// Micro-units, the ledger's scale, so floating point cannot add a percent.
const micros = (n: number) => BigInt(Math.round(n * 1_000_000));

/**
 * An agent's budget this month: of its cost and token parts, the fuller one's
 * share and the day the first runs out if the month goes on as it went so
 * far. `today` is YYYY-MM-DD.
 */
export function agentBudgetFigures(
  budget: AgentBudget,
  today: string,
): AgentBudgetFigures {
  const { month, days, elapsed } = budgetMonth(
    budget.usage.period_start,
    today,
  );
  const parts = (
    [
      [budget.limit.cost_usd, budget.usage.cost_usd],
      [budget.limit.tokens, budget.usage.tokens],
    ] as const
  ).flatMap(([limit, usage]) => {
    if (limit === null) return [];
    // A zero budget is used up before anything is spent.
    const percent =
      micros(limit) === 0n
        ? 100
        : Number((micros(usage.spent) * 100n) / micros(limit));
    const left = limit - usage.spent;
    const pace = usage.spent / elapsed;
    const day =
      left <= 0
        ? 0
        : pace > 0
          ? elapsed + Math.ceil(left / pace)
          : Number.POSITIVE_INFINITY;
    return [{ usage, percent, day }];
  });
  if (parts.length === 0) return { state: "none", percent: null, out: null };
  const percent = Math.max(...parts.map((part) => part.percent));
  const day = Math.min(...parts.map((part) => part.day));
  // The server's flags count what running calls hold as well; the share
  // reached by spending alone means the same stop.
  const stopped = parts.some(
    (part) => part.usage.stopped === true || part.percent >= 100,
  );
  const ownStopped = parts.some(
    (part) =>
      part.usage.agent_stopped === true ||
      part.percent >= budget.usage.agent_stop_percent,
  );
  const out: AgentBudgetOut =
    day === 0
      ? { kind: "spentAll" }
      : day > days
        ? { kind: "notThisMonth" }
        : { kind: "day", month, day };
  return {
    state: stopped ? "stopped" : ownStopped ? "ownStopped" : "ok",
    percent,
    out,
  };
}

const STATE_RANK: Readonly<Record<AgentBudgetState, number>> = {
  stopped: 0,
  ownStopped: 1,
  none: 2,
  ok: 3,
};

/**
 * What needs a look first: stopped, own work stopped, no budget, then within
 * budget; inside each, the fullest first. Ties keep the order received.
 */
export function sortAgentBudgets(
  budgets: readonly AgentBudget[],
  today: string,
): { readonly budget: AgentBudget; readonly figures: AgentBudgetFigures }[] {
  return budgets
    .map((budget) => ({ budget, figures: agentBudgetFigures(budget, today) }))
    .sort(
      (a, b) =>
        STATE_RANK[a.figures.state] - STATE_RANK[b.figures.state] ||
        (b.figures.percent ?? 0) - (a.figures.percent ?? 0),
    );
}

export interface AgentBudgetsProps {
  /** Every agent's budget, all pages; undefined while they are read. */
  readonly budgets: readonly AgentBudget[] | undefined;
  /** Today, YYYY-MM-DD; the viewer's clock by default. */
  readonly today?: string | undefined;
  /** The agent's name as a link to where its budget is set. */
  readonly agentLink?:
    | ((agentId: string, name: string) => ReactNode)
    | undefined;
  /** An ApiErrorState in place of the table when it cannot be read. */
  readonly error?: ReactNode;
  readonly messages?: Partial<AgentBudgetsMessages> | undefined;
}

/** Each agent's monthly budget: how much is used, its state, when it runs out. */
export function AgentBudgets({
  budgets,
  today = new Date().toISOString().slice(0, 10),
  agentLink,
  error,
  messages: override,
}: AgentBudgetsProps): JSX.Element {
  const { messages, format } = useOperationsMessages("agentBudgets", override);
  const [asked, setPage] = useState(1);
  const loading = budgets === undefined;
  const [, todayMonth = 1, todayDay = 1] = today.split("-").map(Number);
  // The rows' month, not the clock's: a tab left open into the next month
  // still shows the month its figures are for.
  const period = budgets?.[0]
    ? budgetMonth(budgets[0].usage.period_start, today)
    : undefined;
  const description = period
    ? messages.monthDay(period.month, period.elapsed)
    : messages.monthDay(todayMonth, todayDay);
  const stopPercent = budgets?.[0]?.usage.agent_stop_percent;
  const intro =
    stopPercent === undefined ? null : (
      <p className="m-0 rounded-control bg-surface-sunken px-3 py-2.5 text-muted-foreground text-sm">
        {messages.intro(stopPercent)}
      </p>
    );
  if (error)
    return (
      <Section title={messages.title} description={description}>
        {error}
      </Section>
    );
  const none = (label: string) => (
    <>
      <span aria-hidden>—</span>
      <span className="sr-only">{label}</span>
    </>
  );
  const rows = budgets === undefined ? [] : sortAgentBudgets(budgets, today);
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  // Rows can leave on a refetch: past the last page reads the last.
  const page = Math.min(asked, pageCount);
  const start = (page - 1) * PAGE_SIZE;
  const shown = rows.slice(start, start + PAGE_SIZE);
  const tokens = (n: number) => messages.tokens(format.tokens(Math.round(n)));
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {intro}
      <Section
        aria-busy={loading || undefined}
        title={messages.title}
        description={description}
      >
        {budgets?.length === 0 ? (
          <p className="m-0 text-muted-foreground text-sm">{messages.empty}</p>
        ) : (
          <Card flush>
            <GridTable
              data-slot={TABLE_SLOT.table}
              aria-label={messages.title}
              columns="minmax(0,1.4fr) minmax(0,1fr) max-content max-content max-content minmax(6rem,0.8fr) max-content minmax(0,1.4fr)"
              narrowAt={640}
              narrowColumns="minmax(0,1fr) max-content"
              align={[
                "start",
                "start",
                "end",
                "end",
                "end",
                "start",
                "start",
                "start",
              ]}
            >
              {/* A phone row carries its figures' names in its own lines. */}
              <GridTableHeader className="[@container(max-width:640px)]:hidden">
                {[
                  messages.agent,
                  messages.team,
                  messages.budget,
                  messages.spent,
                  messages.tokensSpent,
                  messages.used,
                  messages.state,
                  messages.out,
                ].map((head, i) => (
                  <GridTableColumnHeader
                    key={head}
                    data-slot={TABLE_SLOT.head}
                    hideNarrow={!NARROW_KEPT.has(i)}
                  >
                    {head}
                  </GridTableColumnHeader>
                ))}
              </GridTableHeader>
              {budgets === undefined
                ? Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: placeholder rows have nothing else to key on.
                    <GridTableRow key={i} data-slot={TABLE_SLOT.row}>
                      {Array.from({ length: COLUMNS }, (_, j) => (
                        <GridTableCell
                          // biome-ignore lint/suspicious/noArrayIndexKey: one cell per column.
                          key={j}
                          data-slot={TABLE_SLOT.cell}
                          hideNarrow={!NARROW_KEPT.has(j)}
                        >
                          <Value loading width={j === 0 ? "6rem" : "3rem"}>
                            {null}
                          </Value>
                        </GridTableCell>
                      ))}
                    </GridTableRow>
                  ))
                : shown.map(({ budget, figures }) => {
                    const { cost_usd: cost, tokens: tokenLimit } = budget.limit;
                    const budgetText = [
                      cost === null ? null : format.usd(cost),
                      tokenLimit === null ? null : tokens(tokenLimit),
                    ]
                      .filter((part) => part !== null)
                      .join(" · ");
                    const date =
                      figures.out?.kind === "day"
                        ? messages.day(figures.out.month, figures.out.day)
                        : null;
                    const outText =
                      figures.out === null
                        ? messages.ownWorkOff
                        : (date ??
                          (figures.out.kind === "spentAll"
                            ? messages.spentAll
                            : messages.notThisMonth));
                    const outTone =
                      date !== null || figures.out?.kind === "spentAll"
                        ? "text-(color:--werft-tone-caution-fg)"
                        : "text-muted-foreground";
                    const spent = format.usd(budget.usage.cost_usd.spent);
                    const phoneUse = [
                      cost === null ? spent : `${spent} / ${format.usd(cost)}`,
                      figures.percent === null ? null : `${figures.percent}%`,
                    ]
                      .filter((part) => part !== null)
                      .join(" · ");
                    const phoneOut = [
                      budget.team?.name,
                      date === null ? outText : `${messages.outShort} ${date}`,
                    ]
                      .filter((part) => part !== undefined)
                      .join(" · ");
                    return (
                      <GridTableRow
                        key={budget.agent_id}
                        data-slot={TABLE_SLOT.row}
                      >
                        <GridTableCell data-slot={TABLE_SLOT.cell}>
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate" title={budget.name}>
                              {agentLink
                                ? agentLink(budget.agent_id, budget.name)
                                : budget.name}
                            </span>
                            <span
                              className={cn(
                                PHONE_LINE,
                                "text-muted-foreground tabular-nums",
                              )}
                            >
                              {phoneUse}
                            </span>
                            <span
                              className={cn(
                                PHONE_LINE,
                                "text-muted-foreground",
                              )}
                              title={phoneOut}
                            >
                              {phoneOut}
                            </span>
                          </div>
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                          {budget.team === null ? (
                            none(messages.noTeam)
                          ) : (
                            <span
                              className="truncate text-muted-foreground"
                              title={budget.team.name}
                            >
                              {budget.team.name}
                            </span>
                          )}
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                          {budgetText === ""
                            ? none(messages.noBudget)
                            : budgetText}
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                          {spent}
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                          {format.tokens(budget.usage.tokens.spent)}
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                          {figures.percent === null ? (
                            none(messages.noBudget)
                          ) : (
                            <>
                              <Meter
                                className="min-w-12 flex-1"
                                value={Math.min(100, figures.percent)}
                                max={100}
                                label={messages.usedMeter(budget.name)}
                                {...(figures.state === "ok"
                                  ? {}
                                  : { tone: "caution" as const })}
                              />
                              <span className="tabular-nums">
                                {`${figures.percent}%`}
                              </span>
                            </>
                          )}
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell}>
                          <Badge
                            variant={
                              figures.state === "stopped"
                                ? "red"
                                : figures.state === "ownStopped"
                                  ? "amber"
                                  : "gray"
                            }
                          >
                            {messages.states[figures.state]}
                          </Badge>
                        </GridTableCell>
                        <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                          <span
                            className={cn("truncate", outTone)}
                            title={outText}
                          >
                            {outText}
                          </span>
                        </GridTableCell>
                      </GridTableRow>
                    );
                  })}
            </GridTable>
          </Card>
        )}
        {pageCount > 1 ? (
          <Pagination
            className="mt-3"
            page={page}
            pageCount={pageCount}
            onPageChange={setPage}
            range={`${start + 1}–${start + shown.length} / ${rows.length}`}
            messages={messages.pagination}
          />
        ) : null}
        {budgets === undefined ? null : (
          <p className="mt-2 mb-0 text-caption text-subtle-foreground">
            {messages.note}
          </p>
        )}
        <output className="sr-only">{loading ? messages.loading : ""}</output>
      </Section>
    </div>
  );
}
