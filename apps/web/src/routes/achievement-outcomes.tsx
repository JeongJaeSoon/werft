import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { UsageOutcomesResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES, UsageOutcomes } from "@werft-ai/react/components";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** The period's cost against the pull requests its sessions merged. */
export function OutcomeCosts({
  scope,
  since,
  until,
  agentId,
  hideWhenNone,
}: {
  readonly scope: "me" | "installation";
  readonly since: string;
  readonly until: string;
  readonly agentId?: string | undefined;
  /** The page already says the period came to nothing. */
  readonly hideWhenNone: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const query = {
    scope,
    since,
    until,
    ...(agentId === undefined ? {} : { agent_id: agentId }),
  } as const;
  const outcomes = useQuery({
    queryKey: scopedKey(client, "usage-outcomes", query),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/outcomes", { params: { query } }),
      ) as Promise<UsageOutcomesResponse>,
    placeholderData: keepPreviousData,
    retry: false,
  });
  if (hideWhenNone && !outcomes.isError && !outcomes.data?.merged_pr_count)
    return null;
  return (
    <UsageOutcomes
      data={outcomes.isError ? undefined : outcomes.data}
      error={
        outcomes.isError ? (
          <LoadFailure
            error={outcomes.error}
            onRetry={() => void outcomes.refetch()}
          />
        ) : undefined
      }
      messages={
        scope === "me"
          ? {
              description: t("achievements.ownSessions", {
                how: OPERATIONS_MESSAGES[locale].usageOutcomes.description,
              }),
            }
          : undefined
      }
    />
  );
}
