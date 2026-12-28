import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  MemberLimitsResponse,
  UsageSeatTimeResponse,
  UsageSessionsResponse,
} from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  CostliestSessionsCard,
  CostReviewCard,
  SeatTimeCard,
  SessionLimitsCard,
  UsageCell,
} from "@werft-ai/react/components";
import { MoreLink } from "@werft-ai/ui";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  narrowKey,
  narrowQuery,
  type UsageNarrow,
  usageSummaryQuery,
} from "./usage.tsx";

export const USAGE_STALE_MS = 60_000;

interface PeriodProps {
  readonly since: string;
  readonly until: string;
  readonly narrow: UsageNarrow;
}

/** The workspace's calls the period's cost leaves out. */
export function CostReview({ since, until, narrow }: PeriodProps) {
  const { client } = useWerft();
  // The previous period's figures stay until the new one's answer.
  const summary = useQuery({
    ...usageSummaryQuery(client, "installation", since, {
      until,
      ...(narrow.agent_id === undefined ? {} : { agentId: narrow.agent_id }),
      ...(narrow.team_id === undefined ? {} : { teamId: narrow.team_id }),
    }),
    placeholderData: keepPreviousData,
  });
  return (
    <CostReviewCard
      summary={summary.data}
      modelsLink={(children) => (
        <MoreLink asChild size="control" arrow>
          <Link to="/settings/workspace/model-connections">{children}</Link>
        </MoreLink>
      )}
      error={
        summary.isError ? (
          <LoadFailure
            error={summary.error}
            onRetry={() => void summary.refetch()}
          />
        ) : undefined
      }
    />
  );
}

const COSTLIEST_SHOWN = 6;

/** The period's costliest sessions the reader may open and see the cost of. */
export function CostliestSessions({
  scope,
  since,
  until,
  narrow,
  as: View = CostliestSessionsCard,
}: PeriodProps & {
  readonly scope: "installation" | "me";
  readonly as?: typeof CostliestSessionsCard;
}) {
  const { client } = useWerft();
  const sessions = useQuery({
    queryKey: scopedKey(
      client,
      "usage-sessions",
      scope,
      since,
      until,
      ...narrowKey(narrow),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/sessions", {
          params: {
            query: {
              scope,
              since,
              until,
              ...narrowQuery(narrow),
              limit: COSTLIEST_SHOWN,
            },
          },
        }),
      ) as Promise<UsageSessionsResponse>,
    placeholderData: keepPreviousData,
    // The card and the cost's details show one answer.
    staleTime: USAGE_STALE_MS,
    retry: false,
  });
  return (
    <View
      sessions={sessions.data?.sessions}
      error={
        sessions.isError ? (
          <LoadFailure
            error={sessions.error}
            onRetry={() => void sessions.refetch()}
          />
        ) : undefined
      }
    />
  );
}

/** What one session of the reader's may use, which no other screen tells a member. */
export function OwnSessionLimits() {
  const { client } = useWerft();
  const own = useQuery({
    queryKey: scopedKey(client, "limits", "me"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/limits", { params: { query: { scope: "me" } } }),
      ) as Promise<MemberLimitsResponse>,
    retry: false,
  });
  return (
    <SessionLimitsCard
      limits={own.data?.limits}
      error={
        own.isError ? (
          <LoadFailure error={own.error} onRetry={() => void own.refetch()} />
        ) : undefined
      }
    />
  );
}

/** Each team's seat time, which only an admin may read. */
export function SeatTime({ since, until, narrow }: PeriodProps) {
  const { client } = useWerft();
  const seats = useQuery({
    queryKey: scopedKey(
      client,
      "usage-seat-time",
      since,
      until,
      ...narrowKey(narrow),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/seat-time", {
          params: { query: { since, until, ...narrowQuery(narrow) } },
        }),
      ) as Promise<UsageSeatTimeResponse>,
    placeholderData: keepPreviousData,
    retry: false,
  });
  return (
    <UsageCell span={12}>
      <SeatTimeCard
        rows={seats.data?.rows}
        error={
          seats.isError ? (
            <LoadFailure
              error={seats.error}
              onRetry={() => void seats.refetch()}
            />
          ) : undefined
        }
      />
    </UsageCell>
  );
}
