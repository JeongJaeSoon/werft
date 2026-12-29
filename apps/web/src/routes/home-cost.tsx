import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { UsageSeriesResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  costMeasure,
  costWithUnknownPrice,
  hatchNote,
  OPERATIONS_MESSAGES,
  USAGE_COST_TREND_MESSAGES,
  UsageBars,
  usageCosts,
  usageRows,
} from "@werft-ai/react/components";
import {
  Card,
  Meter,
  MoreLink,
  Section,
  Skeleton,
  StatValue,
  Text,
} from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { budgetPercentOf } from "./agent-detail/budget.tsx";
import type { AgentMonth } from "./home-overview.ts";
import { usagePeriod } from "./usage.tsx";

/**
 * The installation's last 30 days by day, the same figures as the usage
 * screen's, and this month against the agents' budgets.
 */
export function HomeCost({
  months,
}: {
  /** Every agent's budget; none while it is read or when it failed. */
  readonly months: readonly AgentMonth[];
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { since, until } = usagePeriod(30);
  const series = useQuery({
    queryKey: scopedKey(client, "home-usage-series", since, until),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/series", {
          params: { query: { scope: "installation", since, until } },
        }),
      ) as Promise<UsageSeriesResponse>,
    retry: false,
  });
  const messages = OPERATIONS_MESSAGES[locale];
  const rows = series.data ? usageRows(series.data) : [];
  const costs = usageCosts(series.data);
  return (
    <Section
      className="min-w-0"
      title={t("home.cost.title")}
      badge={<Text variant="meta">UTC</Text>}
      actions={
        <MoreLink asChild size="control" arrow>
          <Link to="/operations/usage" search={{ days: 30 }}>
            {t("home.cost.details")}
          </Link>
        </MoreLink>
      }
    >
      <Card className="min-w-0 gap-3 p-4">
        {series.isError ? (
          <LoadFailure
            error={series.error}
            onRetry={() => void series.refetch()}
          />
        ) : series.data ? (
          <>
            <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start md:gap-8">
              <div className="min-w-0">
                <Text variant="meta">{t("home.cost.days")}</Text>
                <StatValue asChild>
                  <p className="m-0">
                    {costWithUnknownPrice(
                      messages,
                      costs.total,
                      costs.unknown.total.call_count,
                    )}
                  </p>
                </StatValue>
              </div>
              {months.length > 0 ? <Month months={months} /> : null}
            </div>
            <UsageBars
              rows={rows}
              unit={series.data.bucket ?? "day"}
              label={t("home.cost.chart")}
              measure={costMeasure(messages)}
              small
            />
            {rows.some((row) => row.unreported) ? (
              <Text variant="meta">
                {hatchNote(rows, USAGE_COST_TREND_MESSAGES[locale])}
              </Text>
            ) : null}
          </>
        ) : (
          <Skeleton
            shape="block"
            height="calc(var(--spacing) * 48)"
            decorative
          />
        )}
      </Card>
    </Section>
  );
}

function Month({ months }: { readonly months: readonly AgentMonth[] }) {
  const { t, locale } = useI18n();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const sum = (of: (month: AgentMonth) => number) =>
    months.reduce((total, month) => total + of(month), 0);
  const spent = sum((month) => month.usage.cost_usd.spent);
  const limit = sum((month) => month.limit.cost_usd);
  const percent = budgetPercentOf(spent, limit);
  const stop = months[0]?.usage.agent_stop_percent ?? 100;
  return (
    <Link
      to="/operations/limits"
      className="group/month grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 text-inherit no-underline focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 md:grid-cols-[auto_--spacing(40)_auto] md:border-l md:pl-8"
    >
      <Text as="span" variant="meta" className="col-span-full">
        {t("home.cost.month")}
      </Text>
      <span className="font-medium text-label leading-8 tabular-nums">
        {usd(spent)}
      </span>
      {percent === null ? null : (
        <>
          <Meter
            size="share"
            value={spent}
            max={limit}
            label={t("home.agents.budget")}
            tone={percent >= stop ? "caution" : undefined}
          />
          <Text
            as="span"
            variant="meta"
            className="group-hover/month:underline"
          >
            {t("home.cost.ofBudget", {
              limit: usd(limit).replace(/\.00$/, ""),
              percent,
            })}
          </Text>
        </>
      )}
    </Link>
  );
}
