import { useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type { UsageAchievementsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { administeredAgentsQuery, scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";

const DAY_MS = 86_400_000;

export const ACHIEVEMENT_PERIODS = ["30", "7", "month"] as const;
export type AchievementPeriod = (typeof ACHIEVEMENT_PERIODS)[number];

// Cut at the next UTC midnight, as the usage screens are, so the query key
// stays the same all day.
export function achievementPeriod(
  period: AchievementPeriod | "1",
  now = new Date(),
): { readonly since: string; readonly until: string } {
  const until = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  const since =
    period === "month"
      ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
      : until - Number(period) * DAY_MS;
  return {
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface AchievementsSearch {
  readonly period?: AchievementPeriod;
  readonly agent_id?: string;
}

export function achievementsSearch(
  search: Record<string, unknown>,
): AchievementsSearch {
  // The router reads a bare number in an address as one.
  const period = ACHIEVEMENT_PERIODS.find(
    (name) => name === String(search.period),
  );
  return {
    ...(period ? { period } : {}),
    ...(typeof search.agent_id === "string" && UUID.test(search.agent_id)
      ? { agent_id: search.agent_id }
      : {}),
  };
}

type Scope = "installation" | "agent" | "me";

/**
 * Whose achievements the reader counts: everyone's with the installation's
 * figures, everyone's on an agent they administer, else their own. Unknown
 * for an agent until those they administer are read.
 */
export function useAchievementScope(): (agentId: string) => Scope | undefined {
  const { client } = useWerft();
  const everyone = useHasPermission("usage.installation_read");
  const administered = useQuery({
    ...administeredAgentsQuery(client),
    enabled: !everyone,
  });
  return (agentId) =>
    everyone
      ? "installation"
      : administered.data?.items.some((agent) => agent.id === agentId)
        ? "agent"
        : agentId !== "" && administered.isLoading
          ? undefined
          : "me";
}

export function usageAchievementsQuery(
  client: ApiClient,
  query: {
    readonly scope: Scope;
    readonly since: string;
    readonly until: string;
    readonly agent_id?: string;
    readonly category_id?: string;
  },
) {
  return {
    queryKey: scopedKey(client, "usage-achievements", query),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/achievements", { params: { query } }),
      ) as Promise<UsageAchievementsResponse>,
    retry: false as const,
  };
}
