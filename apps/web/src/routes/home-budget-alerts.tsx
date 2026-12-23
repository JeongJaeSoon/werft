import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  formatRelativeTime,
  formatTimestamp,
  Link,
  Section,
  Text,
} from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * The inbox's budget lines, of the agents whose budget this person may read.
 * The server leaves out the rest, so a person with none sees nothing here,
 * and a read that failed hides the section.
 */
export function HomeBudgetAlerts() {
  const { client } = useWerft();
  const { t, locale } = useI18n();
  const alerts = useQuery({
    queryKey: scopedKey(client, "agent-budget-alerts"),
    queryFn: async () =>
      (await unwrap(client.GET("/v1/agent-budget-alerts"))).items,
  });
  const items = alerts.data ?? [];
  if (items.length === 0) return null;
  return (
    <Section title={t("home.budgetAlerts.title")}>
      <ul
        aria-label={t("home.budgetAlerts.title")}
        className="m-0 grid list-none divide-y divide-border p-0"
      >
        {items.map((alert) => {
          const stopped = alert.percent === 100;
          return (
            <li
              key={alert.agent_id}
              data-slot="table-row"
              className="grid min-w-0 gap-1 py-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <Text className="min-w-0 truncate font-medium">
                  {alert.agent_name}
                </Text>
                <Badge variant={stopped ? "red" : "amber"}>
                  {t(
                    stopped
                      ? "home.budgetAlerts.stopped"
                      : "home.budgetAlerts.agentStopped",
                  )}
                </Badge>
                <time
                  dateTime={alert.reached_at}
                  title={formatTimestamp(alert.reached_at, locale)}
                  className="text-muted-foreground text-control"
                >
                  {formatRelativeTime(alert.reached_at, locale)}
                </time>
                <Link asChild variant="table">
                  <RouterLink
                    to="/agents/$id"
                    params={{ id: alert.agent_id }}
                    search={{ tab: "settings" }}
                    hash="set-budget"
                  >
                    {t("home.budgetAlerts.toBudget")}
                  </RouterLink>
                </Link>
              </div>
              <Text variant="meta">
                {t(
                  stopped
                    ? "home.budgetAlerts.stoppedNote"
                    : "home.budgetAlerts.agentStoppedNote",
                )}
              </Text>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
