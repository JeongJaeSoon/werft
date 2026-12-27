import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { OverviewResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace, OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  MoreLink,
  RelativeTime,
  Section,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { failedRead, LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  achievementPeriod,
  usageAchievementsQuery,
  useAchievementScope,
} from "./achievements-data.ts";
import { budgetPercentOf } from "./agent-detail/budget.tsx";
import type { AgentMonth } from "./home-overview.ts";
import type { SessionsSearch } from "./sessions.tsx";

type OverviewAgent = OverviewResponse["agents"][number];

const BAD = "text-(color:--werft-tone-danger-fg)";
const DONE_TODAY = {
  finished: "home.agents.finished",
  failed: "home.agents.failed",
  replies: "home.agents.replies",
} as const;

/** The agents that worked last: today, and this month's results and cost. */
export function HomeAgents({
  agents,
  months,
  owner,
  scope,
  now,
}: {
  readonly agents: readonly OverviewAgent[];
  readonly months: readonly AgentMonth[];
  readonly owner: boolean;
  /** What keeps a list to the sessions the figures count. */
  readonly scope: Pick<SessionsSearch, "relation">;
  readonly now: number;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const scopeOf = useAchievementScope();
  const achievements = useQueries({
    queries: agents.map(({ agent }) => {
      const scope = scopeOf(agent.id);
      return {
        ...usageAchievementsQuery(client, {
          scope: scope ?? "me",
          ...achievementPeriod("month"),
          agent_id: agent.id,
        }),
        enabled: scope !== undefined,
      };
    }),
  });
  const results = achievements.map(({ data }) => {
    if (!data || data.achievement_count === 0) return undefined;
    const counted = data.by_category.filter(
      (category) => category.achievement_count > 0,
    );
    return {
      name:
        counted.length === 1 && counted[0]
          ? counted[0].name
          : t("achievements.title"),
      count: data.achievement_count,
    };
  });
  // A budget that could not be read is said by the to-dos, which share it.
  const failed = achievements.filter(failedRead);
  // A workspace with no rules counts none, and the column would be empty.
  const withResults = results.some((result) => result !== undefined);
  const title = t(owner ? "home.agents.title" : "home.agents.mine");
  return (
    <Section
      className="min-w-0"
      title={title}
      actions={
        <MoreLink asChild size="control" arrow>
          <Link to="/agents">{t("home.agents.all")}</Link>
        </MoreLink>
      }
    >
      <TableContainer label={title}>
        <Table stackOnPhone aria-label={title}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={3}>
                {t("sessionList.column.agent")}
              </TableHead>
              <TableHead scope="col" ratio={withResults ? 3 : 4}>
                {t("home.today.title")}
              </TableHead>
              {withResults ? (
                <TableHead scope="col" ratio={2}>
                  {t("home.agents.results")}
                </TableHead>
              ) : null}
              <TableHead scope="col" variant="numeric" ratio={1}>
                {t("home.agents.cost")}
              </TableHead>
              <TableHead scope="col" variant="numeric" ratio={1}>
                {t("home.agents.budget")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("home.agents.lastActive")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {agents.map((row, index) => (
              <AgentRow
                key={row.agent.id}
                row={row}
                month={months.find(({ id }) => id === row.agent.id)}
                result={withResults ? (results[index] ?? null) : undefined}
                owner={owner}
                scope={scope}
                now={now}
              />
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {failed[0] ? (
        <LoadFailure
          kept
          error={failed[0].error}
          onRetry={() => {
            for (const read of failed) void read.refetch();
          }}
        />
      ) : null}
    </Section>
  );
}

function AgentRow({
  row,
  month,
  result,
  owner,
  scope,
  now,
}: {
  readonly row: OverviewAgent;
  readonly month: AgentMonth | undefined;
  /** Null with none this month; absent where no agent has any. */
  readonly result:
    | { readonly name: string; readonly count: number }
    | null
    | undefined;
  readonly owner: boolean;
  readonly scope: Pick<SessionsSearch, "relation">;
  readonly now: number;
}) {
  const { t, locale } = useI18n();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const { agent } = row;
  const today = (["finished", "failed", "replies"] as const).flatMap((pick) =>
    row[pick] > 0
      ? [{ pick, text: t(DONE_TODAY[pick], { count: row[pick] }) }]
      : [],
  );
  // Only the failure itself is red, not the day it was.
  const [before, after] = t("home.agents.todayFact").split("{fact}");
  const percent =
    month && budgetPercentOf(month.usage.cost_usd.spent, month.limit.cost_usd);
  return (
    <TableRow>
      <TableCell
        lead={<AgentFace agent={agent} />}
        summary={
          today.length === 0 ? (
            t("home.agents.noneToday")
          ) : (
            <TableFacts
              facts={today.map(({ pick, text }, index) => (
                <Fragment key={pick}>
                  {index === 0 ? before : null}
                  <span className={pick === "failed" ? BAD : undefined}>
                    {text}
                  </span>
                  {index === 0 ? after : null}
                </Fragment>
              ))}
            />
          )
        }
      >
        <TextLink asChild className="text-foreground">
          <Link to="/agents/$id" params={{ id: agent.id }}>
            {agent.name}
          </Link>
        </TextLink>
      </TableCell>
      <TableCell>
        {today.length === 0 ? (
          <None />
        ) : (
          today.map(({ pick, text }, index) => (
            <Fragment key={pick}>
              {index > 0 ? (
                <Text as="span" variant="meta">
                  {" · "}
                </Text>
              ) : null}
              <CellLink
                className={pick === "failed" ? BAD : undefined}
                link={
                  <Link
                    to="/sessions"
                    search={{
                      pick,
                      agent_id: agent.id,
                      ...(pick === "replies" ? {} : scope),
                    }}
                  >
                    {text}
                  </Link>
                }
              />
            </Fragment>
          ))
        )}
      </TableCell>
      {result === undefined ? null : (
        <TableCell>
          {result === null ? (
            <None />
          ) : (
            <CellLink
              link={
                <Link
                  to="/achievements"
                  search={{ period: "month", agent_id: agent.id }}
                >
                  {`${result.name} ${result.count.toLocaleString("en-US")}`}
                </Link>
              }
            />
          )}
        </TableCell>
      )}
      <TableCell variant="numeric">
        {month === undefined ? (
          <None />
        ) : (
          <CellLink
            link={
              owner ? (
                <Link to="/operations/limits">
                  {usd(month.usage.cost_usd.spent)}
                </Link>
              ) : (
                <Link
                  to="/agents/$id"
                  params={{ id: agent.id }}
                  search={{ tab: "settings" }}
                  hash="set-budget"
                >
                  {usd(month.usage.cost_usd.spent)}
                </Link>
              )
            }
          />
        )}
      </TableCell>
      <TableCell variant="numeric">
        {month === undefined || percent === null || percent === undefined ? (
          <None />
        ) : (
          <span
            className={
              percent >= month.usage.agent_stop_percent
                ? "text-(color:--werft-tone-attention-fg)"
                : "text-muted-foreground"
            }
          >
            {percent}%
          </span>
        )}
      </TableCell>
      <TableCell keepOnPhone>
        {row.running > 0 ? (
          <StatusText status="run">{t("home.now.running")}</StatusText>
        ) : (
          <RelativeTime
            value={row.last_active_at}
            locale={locale}
            now={now}
            className="text-muted-foreground"
          />
        )}
      </TableCell>
    </TableRow>
  );
}

const None = (): ReactNode => (
  <Text as="span" variant="meta">
    —
  </Text>
);

/** A figure's link reads as the figure until it is pointed at. */
const CellLink = ({
  link,
  className = "text-inherit",
}: {
  readonly link: ReactElement;
  readonly className?: string | undefined;
}) => (
  <TextLink asChild className={`font-normal ${className}`}>
    {link}
  </TextLink>
);
