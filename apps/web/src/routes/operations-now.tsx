import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type { ExecutionQueueFlow } from "@werft-ai/contracts/execution-queue";
import { readOnceMore, scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  AgentsNowCard,
  type AgentsNowCardProps,
  MoreLink,
  OPERATIONS_MESSAGES,
  QueueHistoryChart,
  type QueueHistorySpan,
  QueueLineCard,
  SeatSessionsCard,
  StorageCard,
  UsageCell,
  UsageGrid,
  useMinute,
} from "@werft-ai/react/components";
import { Card } from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { UnansweredAgentsNotice } from "../components/unanswered-agents.tsx";
import { UsageClock } from "../components/usage-clock.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { INSTALLATION_READ, useInstallationLimits } from "./execution-now.tsx";
import { NowFigures, useNowCounts } from "./now-figures.tsx";
import { SEATS_ID } from "./operations-search.ts";

export function OperationsNowScreen() {
  const reader = useHasPermission(INSTALLATION_READ);
  const now = useMinute(true);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <UnansweredAgentsNotice />
      <NowFigures now={now} />
      {reader ? <InstallationNow /> : <ViewerAgentsNow />}
    </div>
  );
}

const agentLink: AgentsNowCardProps["agentLink"] = (id, link) => (
  <Link to="/agents/$id" params={{ id }} className={link.className}>
    {link.children}
  </Link>
);

/**
 * The sessions the viewer may see, by agent: the split of the figures above,
 * from the same answer. An older api sends none, and the card is left out. A
 * failed read is said by the figures.
 */
function ViewerAgentsNow() {
  const counts = useNowCounts(true);
  if (counts.isError || (counts.data && !counts.data.agents)) return null;
  return (
    <AgentsNowCard
      agents={counts.data?.agents}
      counted={true}
      agentLink={agentLink}
    />
  );
}

/**
 * The seats, their line and who holds them, for the installation's readers.
 * A card an older api sends no figures for is left out.
 */
function InstallationNow() {
  const { client } = useWerft();
  const { t, locale } = useI18n();
  const [span, setSpan] = useState<QueueHistorySpan>("hour");
  const read = useInstallationLimits(true);
  // Its failure and the retry are said above, by the figures that share it.
  const limits = read.isError ? null : read.data;
  const queue = useQuery({
    queryKey: scopedKey(client, "execution-queue"),
    queryFn: () =>
      unwrap(client.GET("/v1/execution-queue")) as Promise<ExecutionQueueFlow>,
    refetchInterval: readOnceMore(60_000),
    retry: false,
  });
  const flow = queue.data;
  const older = queue.isError && isApiError(queue.error, "NOT_FOUND");
  const shows = (figures: unknown) =>
    !queue.isError && (flow === undefined || figures !== undefined);
  return (
    <div aria-busy={queue.isPending || read.isPending || undefined}>
      {flow ? (
        <UsageClock>
          {t("operations.now.asOf", {
            at: OPERATIONS_MESSAGES[locale].format.clock(flow.refreshed_at),
          })}
        </UsageClock>
      ) : null}
      <UsageGrid>
        {queue.isError && !older ? (
          <UsageCell span={12}>
            <Card className="py-0">
              <LoadFailure
                error={queue.error}
                onRetry={() => void queue.refetch()}
              />
            </Card>
          </UsageCell>
        ) : null}
        {shows(flow?.history) ? (
          <UsageCell span={12}>
            <div id={SEATS_ID} className="flex scroll-mt-4 flex-col">
              <QueueHistoryChart
                history={flow?.history}
                span={span}
                onSpanChange={setSpan}
              />
            </div>
          </UsageCell>
        ) : null}
        {shows(flow) ? (
          <UsageCell span={6}>
            <QueueLineCard
              flow={flow}
              limits={limits}
              rulesLink={(label) => (
                <MoreLink asChild size="control" arrow>
                  <Link to="/settings/workspace/limits">{label}</Link>
                </MoreLink>
              )}
            />
          </UsageCell>
        ) : null}
        {limits === null ? null : (
          <UsageCell span={6}>
            <StorageCard limits={limits} />
          </UsageCell>
        )}
        {shows(flow?.seat_sessions) ? (
          <UsageCell span={12}>
            <SeatSessionsCard
              sessions={flow?.seat_sessions}
              readAt={flow?.refreshed_at}
            />
          </UsageCell>
        ) : null}
        {shows(flow?.agents) ? (
          <UsageCell span={12}>
            <AgentsNowCard
              agents={flow?.agents}
              // The two came in one release.
              counted={flow === undefined || flow.seat_sessions !== undefined}
              agentLink={agentLink}
            />
          </UsageCell>
        ) : null}
      </UsageGrid>
    </div>
  );
}
