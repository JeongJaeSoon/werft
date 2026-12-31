import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  ListAchievementCategoriesResponse,
  ListAchievementRulesResponse,
  ListAchievementTypesResponse,
  UsageAchievementsResponse,
} from "@werft-ai/contracts";
import { readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { achievementPeriod } from "./achievements-data.ts";

export const rulesQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: scopedKey(client, "achievement-rules"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/achievement-rules"),
      ) as Promise<ListAchievementRulesResponse>,
    retry: false,
  });

export function useCatalog() {
  const { client } = useWerft();
  const categories = useQuery({
    queryKey: scopedKey(client, "achievement-categories"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/achievement-categories"),
      ) as Promise<ListAchievementCategoriesResponse>,
    retry: false,
  });
  const types = useQuery({
    queryKey: scopedKey(client, "achievement-types"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/achievement-types"),
      ) as Promise<ListAchievementTypesResponse>,
    retry: false,
  });
  const rules = useQuery(rulesQuery(client));
  return { categories, types, rules };
}

/**
 * The workspace's figures for a period, or `readable: false` for a caller who
 * cannot read them: their own sessions would pass for the workspace's spend.
 */
export function useUsage(span: "1" | "30" | "month") {
  const { client } = useWerft();
  const allowed = useHasPermission("usage.installation_read");
  const query = { scope: "installation", ...achievementPeriod(span) } as const;
  const figures = useQuery({
    queryKey: scopedKey(client, "usage-achievements", query),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/achievements", { params: { query } }),
      ) as Promise<UsageAchievementsResponse>,
    enabled: allowed,
    refetchInterval: readOnceMore(),
    retry: false,
  });
  return { data: figures.data, readable: allowed && !figures.isError };
}
