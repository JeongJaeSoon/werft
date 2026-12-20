import type { ListTeamBudgetsResponse } from "@werft-ai/contracts";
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
  Section,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { TeamBudgetsMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { TABLE_SLOT } from "./table-slots.ts";
import { useOperationsMessages } from "./use-messages.ts";

export type TeamBudget = ListTeamBudgetsResponse["items"][number];

const DAY_MS = 86_400_000;
const PLACEHOLDER_ROWS = 2;
const COLUMNS = 7;

// GridTable's narrowAt={640}, where every column but the team's drops.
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

export type TeamBudgetOut =
  | { readonly kind: "day"; readonly month: number; readonly day: number }
  | { readonly kind: "notThisMonth" }
  | { readonly kind: "spentAll" };

export interface TeamBudgetFigures {
  /** The part of the budget read: cost, else tokens; null with neither set. */
  readonly unit: "usd" | "tokens" | null;
  readonly limit: number | null;
  readonly spent: number;
  readonly left: number | null;
  /** Floored, so a share short of the stop never reads as it. */
  readonly percent: number | null;
  /** Spent per day of the month so far, today counted. */
  readonly pace: number;
  readonly out: TeamBudgetOut | null;
}

/**
 * A team's budget this month and the day it runs out if the month goes on as
 * it went so far. `today` is a date in the budget's zone, YYYY-MM-DD.
 */
export function teamBudgetFigures(
  budget: TeamBudget,
  today: string,
): TeamBudgetFigures {
  const { month, days, elapsed } = budgetMonth(
    budget.usage.period_start,
    today,
  );
  const unit =
    budget.limit.cost_usd !== null
      ? "usd"
      : budget.limit.tokens !== null
        ? "tokens"
        : null;
  const limit = unit === "tokens" ? budget.limit.tokens : budget.limit.cost_usd;
  const spent =
    unit === "tokens" ? budget.usage.tokens.spent : budget.usage.cost_usd.spent;
  const pace = spent / elapsed;
  if (unit === null || limit === null)
    return {
      unit: null,
      limit: null,
      spent,
      left: null,
      percent: null,
      pace,
      out: null,
    };
  // Micro-units, the ledger's scale, so floating point cannot add a percent.
  const micros = (n: number) => BigInt(Math.round(n * 1_000_000));
  // A zero budget is used up before anything is spent.
  const percent =
    micros(limit) === 0n ? 100 : Number((micros(spent) * 100n) / micros(limit));
  const left = limit - spent;
  const day = left <= 0 ? 0 : pace > 0 ? elapsed + Math.ceil(left / pace) : 0;
  const out: TeamBudgetOut =
    left <= 0
      ? { kind: "spentAll" }
      : day === 0 || day > days
        ? { kind: "notThisMonth" }
        : { kind: "day", month, day };
  return { unit, limit, spent, left, percent, pace, out };
}

export interface TeamBudgetsProps {
  /** Every team's budget, all pages; undefined while they are read. */
  readonly budgets: readonly TeamBudget[] | undefined;
  /** Today in the budget's zone, YYYY-MM-DD; the viewer's clock by default. */
  readonly today?: string | undefined;
  /** The team's name as a link to where its budget is changed. */
  readonly teamLink?: ((teamId: string, name: string) => ReactNode) | undefined;
  /** An ApiErrorState in place of the table when it cannot be read. */
  readonly error?: ReactNode;
  readonly messages?: Partial<TeamBudgetsMessages> | undefined;
}

/** Each team's monthly budget: spent, left, and when it runs out. */
export function TeamBudgets({
  budgets,
  today: givenToday,
  teamLink,
  error,
  messages: override,
}: TeamBudgetsProps): JSX.Element {
  const { messages, format } = useOperationsMessages("teamBudgets", override);
  const loading = budgets === undefined;
  // One zone cuts every team's month.
  const zone = budgets?.[0]?.usage.time_zone ?? "UTC";
  // en-CA writes a date as YYYY-MM-DD.
  const today =
    givenToday ??
    new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
  const [, todayMonth = 1, todayDay = 1] = today.split("-").map(Number);
  // The rows' month, not the clock's: a tab left open into the next month
  // still shows the month its figures are for.
  const period = budgets?.[0]
    ? budgetMonth(budgets[0].usage.period_start, today)
    : undefined;
  const description = period
    ? messages.monthDay(period.month, period.elapsed)
    : messages.monthDay(todayMonth, todayDay);
  if (error)
    return (
      <Section title={messages.title} description={description}>
        {error}
      </Section>
    );
  const none = (
    <>
      <span aria-hidden>—</span>
      <span className="sr-only">{messages.noBudget}</span>
    </>
  );
  const stopPercent = budgets?.[0]?.usage.agent_stop_percent;
  return (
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
            columns="minmax(0,1fr) max-content max-content max-content minmax(6rem,0.8fr) max-content minmax(0,1.6fr)"
            narrowAt={640}
            narrowColumns="minmax(0,1fr)"
            align={["start", "end", "end", "end", "start", "end", "start"]}
          >
            {/* A phone row carries its figures' names in its own lines. */}
            <GridTableHeader className="[@container(max-width:640px)]:hidden">
              {[
                messages.team,
                messages.budget,
                messages.spent,
                messages.left,
                messages.used,
                messages.pace,
                messages.out,
              ].map((head, i) => (
                <GridTableColumnHeader
                  key={head}
                  data-slot={TABLE_SLOT.head}
                  hideNarrow={i > 0}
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
                        hideNarrow={j > 0}
                      >
                        <Value loading width={j === 0 ? "6rem" : "3rem"}>
                          {null}
                        </Value>
                      </GridTableCell>
                    ))}
                  </GridTableRow>
                ))
              : budgets.map((budget) => {
                  const figures = teamBudgetFigures(budget, today);
                  const amount = (n: number) =>
                    figures.unit === "tokens"
                      ? messages.tokens(format.tokens(Math.round(n)))
                      : format.usd(n);
                  const stopped =
                    budget.usage.cost_usd.agent_stopped === true ||
                    budget.usage.tokens.agent_stopped === true;
                  const date =
                    figures.out?.kind === "day"
                      ? messages.day(figures.out.month, figures.out.day)
                      : null;
                  const outText = stopped
                    ? messages.stopped
                    : figures.unit === null
                      ? messages.noBudgetOut
                      : (date ??
                        (figures.out?.kind === "spentAll"
                          ? messages.spentAll
                          : messages.notThisMonth));
                  const caution =
                    stopped ||
                    figures.unit === null ||
                    (figures.percent !== null &&
                      figures.percent >= budget.usage.agent_stop_percent);
                  const outTone =
                    caution || date !== null
                      ? "text-(color:--werft-tone-caution-fg)"
                      : "text-muted-foreground";
                  const phoneOut =
                    date !== null && !stopped
                      ? `${messages.out} ${date}`
                      : outText;
                  return (
                    <GridTableRow
                      key={budget.team_id}
                      data-slot={TABLE_SLOT.row}
                    >
                      <GridTableCell data-slot={TABLE_SLOT.cell}>
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate" title={budget.name}>
                            {teamLink
                              ? teamLink(budget.team_id, budget.name)
                              : budget.name}
                          </span>
                          <span
                            className={cn(PHONE_LINE, "text-muted-foreground")}
                          >
                            {figures.limit === null || figures.left === null
                              ? messages.noBudget
                              : `${messages.left} ${amount(Math.max(0, figures.left))} / ${amount(figures.limit)} · ${messages.used} ${figures.percent}%`}
                          </span>
                          <span
                            className={cn(PHONE_LINE, outTone)}
                            title={phoneOut}
                          >
                            {phoneOut}
                          </span>
                        </div>
                      </GridTableCell>
                      <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                        {figures.limit === null ? (
                          <Badge>{messages.noBudget}</Badge>
                        ) : (
                          amount(figures.limit)
                        )}
                      </GridTableCell>
                      <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                        {amount(figures.spent)}
                      </GridTableCell>
                      <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                        {figures.left === null
                          ? none
                          : amount(Math.max(0, figures.left))}
                      </GridTableCell>
                      <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                        {figures.percent === null ? (
                          none
                        ) : (
                          <>
                            <Meter
                              className="min-w-12 flex-1"
                              value={figures.percent}
                              max={100}
                              label={messages.usedMeter(budget.name)}
                              {...(caution ? { tone: "caution" as const } : {})}
                            />
                            <span className="tabular-nums">
                              {`${figures.percent}%`}
                            </span>
                          </>
                        )}
                      </GridTableCell>
                      <GridTableCell data-slot={TABLE_SLOT.cell} hideNarrow>
                        {amount(figures.pace)}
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
      {stopPercent === undefined ? null : (
        <p className="mt-2 mb-0 text-caption text-subtle-foreground">
          {messages.note(stopPercent, zone)}
        </p>
      )}
      <output className="sr-only">{loading ? messages.loading : ""}</output>
    </Section>
  );
}
