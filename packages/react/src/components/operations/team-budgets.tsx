import type { ListTeamBudgetsResponse } from "@werft-ai/contracts";
import {
  Badge,
  Card,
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
import { useOperationsMessages } from "./use-messages.ts";

export type TeamBudget = ListTeamBudgetsResponse["items"][number];

const DAY_MS = 86_400_000;
const PLACEHOLDER_ROWS = 2;

export type TeamBudgetOut =
  | { readonly kind: "day"; readonly month: number; readonly day: number }
  | { readonly kind: "notThisMonth" }
  | { readonly kind: "spentAll" };

export interface TeamBudgetFigures {
  /** Null when the team sets no cost budget. */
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
 * The cost part of a team's budget this month and the day it runs out if the
 * month goes on as it went so far. `today` is a UTC date, YYYY-MM-DD.
 */
export function teamBudgetFigures(
  budget: TeamBudget,
  today: string,
): TeamBudgetFigures {
  const start = Date.parse(budget.usage.period_start);
  const elapsed = Math.max(
    1,
    Math.floor((Date.parse(today) - start) / DAY_MS) + 1,
  );
  const first = new Date(start);
  const month = first.getUTCMonth() + 1;
  const monthDays = new Date(
    Date.UTC(first.getUTCFullYear(), month, 0),
  ).getUTCDate();
  const limit = budget.limit.cost_usd;
  const spent = budget.usage.cost_usd.spent;
  const pace = spent / elapsed;
  if (limit === null)
    return { limit, spent, left: null, percent: null, pace, out: null };
  // Micro-dollars, the ledger's scale, so floating point cannot add a percent.
  const micros = (usd: number) => BigInt(Math.round(usd * 1_000_000));
  const percent =
    micros(limit) === 0n
      ? null
      : Number((micros(spent) * 100n) / micros(limit));
  const left = limit - spent;
  const day = left <= 0 ? 0 : pace > 0 ? elapsed + Math.ceil(left / pace) : 0;
  const out: TeamBudgetOut =
    left <= 0
      ? { kind: "spentAll" }
      : day === 0 || day > monthDays
        ? { kind: "notThisMonth" }
        : { kind: "day", month, day };
  return { limit, spent, left, percent, pace, out };
}

export interface TeamBudgetsProps {
  /** Every team's budget, all pages; undefined while they are read. */
  readonly budgets: readonly TeamBudget[] | undefined;
  /** Today, UTC, YYYY-MM-DD; the viewer's clock by default. */
  readonly today?: string | undefined;
  /** The team's name as a link to where its budget is changed. */
  readonly teamLink?: ((teamId: string, name: string) => ReactNode) | undefined;
  /** An ApiErrorState in place of the table when it cannot be read. */
  readonly error?: ReactNode;
  readonly messages?: Partial<TeamBudgetsMessages> | undefined;
}

/** Each team's monthly cost budget: spent, left, and when it runs out. */
export function TeamBudgets({
  budgets,
  today = new Date().toISOString().slice(0, 10),
  teamLink,
  error,
  messages: override,
}: TeamBudgetsProps): JSX.Element {
  const { messages, format } = useOperationsMessages("teamBudgets", override);
  const loading = budgets === undefined;
  const [, month = 1, day = 1] = today.split("-").map(Number);
  const description = messages.monthDay(month, day);
  if (error)
    return (
      <Section title={messages.title} description={description}>
        {error}
      </Section>
    );
  const none = (
    <>
      <span aria-hidden>—</span>
      <span className="sr-only">{messages.noLimit}</span>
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
            aria-label={messages.title}
            columns="minmax(0,1.2fr) max-content max-content max-content minmax(8rem,1fr) max-content minmax(0,1.2fr)"
            narrowAt={640}
            narrowCards
            align={["start", "end", "end", "end", "start", "end", "start"]}
          >
            <GridTableHeader>
              <GridTableColumnHeader>{messages.team}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.budget}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.spent}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.left}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.used}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.pace}</GridTableColumnHeader>
              <GridTableColumnHeader>{messages.out}</GridTableColumnHeader>
            </GridTableHeader>
            {budgets === undefined
              ? Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: placeholder rows have nothing else to key on.
                  <GridTableRow key={i}>
                    {Array.from({ length: 7 }, (_, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: one cell per column.
                      <GridTableCell key={j}>
                        <Value loading width={j === 0 ? "6rem" : "3rem"}>
                          {null}
                        </Value>
                      </GridTableCell>
                    ))}
                  </GridTableRow>
                ))
              : budgets.map((budget) => {
                  const figures = teamBudgetFigures(budget, today);
                  const stopped =
                    budget.usage.cost_usd.agent_stopped === true ||
                    budget.usage.tokens.agent_stopped === true;
                  const outText = stopped
                    ? messages.stopped
                    : figures.out === null
                      ? null
                      : figures.out.kind === "day"
                        ? messages.day(figures.out.month, figures.out.day)
                        : figures.out.kind === "spentAll"
                          ? messages.spentAll
                          : messages.notThisMonth;
                  const caution =
                    stopped ||
                    (figures.percent !== null &&
                      figures.percent >= budget.usage.agent_stop_percent);
                  return (
                    <GridTableRow key={budget.team_id}>
                      <GridTableCell cardLabel={messages.team}>
                        <span className="truncate" title={budget.name}>
                          {teamLink
                            ? teamLink(budget.team_id, budget.name)
                            : budget.name}
                        </span>
                      </GridTableCell>
                      <GridTableCell cardLabel={messages.budget}>
                        {figures.limit === null ? (
                          <Badge>{messages.noLimit}</Badge>
                        ) : (
                          format.usd(figures.limit)
                        )}
                      </GridTableCell>
                      <GridTableCell cardLabel={messages.spent}>
                        {format.usd(figures.spent)}
                      </GridTableCell>
                      <GridTableCell cardLabel={messages.left}>
                        {figures.left === null
                          ? none
                          : format.usd(Math.max(0, figures.left))}
                      </GridTableCell>
                      <GridTableCell cardLabel={messages.used}>
                        {figures.limit === null ? (
                          none
                        ) : (
                          <>
                            <Meter
                              className="min-w-12 flex-1"
                              value={figures.spent}
                              max={figures.limit}
                              label={messages.usedMeter(budget.name)}
                              {...(caution ? { tone: "caution" as const } : {})}
                            />
                            <span className="tabular-nums">
                              {figures.percent === null
                                ? "—"
                                : `${figures.percent}%`}
                            </span>
                          </>
                        )}
                      </GridTableCell>
                      <GridTableCell cardLabel={messages.pace}>
                        {format.usd(figures.pace)}
                      </GridTableCell>
                      <GridTableCell cardLabel={messages.out}>
                        {outText === null ? (
                          none
                        ) : (
                          <span
                            className={
                              caution || figures.out?.kind === "day"
                                ? "truncate text-(color:--werft-tone-caution-fg)"
                                : "truncate text-muted-foreground"
                            }
                            title={outText}
                          >
                            {outText}
                          </span>
                        )}
                      </GridTableCell>
                    </GridTableRow>
                  );
                })}
          </GridTable>
        </Card>
      )}
      {stopPercent === undefined ? null : (
        <p className="mt-2 mb-0 text-caption text-subtle-foreground">
          {messages.note(stopPercent)}
        </p>
      )}
      <output className="sr-only">{loading ? messages.loading : ""}</output>
    </Section>
  );
}
