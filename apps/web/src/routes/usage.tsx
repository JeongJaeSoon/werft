import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  UsageSummaryQuery,
  UsageSummaryResponse,
} from "@werft-ai/contracts";
import { scopedKey } from "../api/queries.ts";
import type { Translate } from "../i18n/i18n.tsx";

const DAY_MS = 86_400_000;

/** A usage read kept to a team's agents, one agent, or both. */
export interface UsageNarrow {
  readonly team_id?: string | undefined;
  readonly agent_id?: string | undefined;
}

/**
 * A breakdown's first `limit` rows with the others summed into its rest, or
 * the rows whose name holds `q`. An API from before them answers every row.
 */
export interface UsageBreakdownRows {
  readonly limit?: number | undefined;
  readonly q?: string | undefined;
}

export function narrowed(narrow: UsageNarrow): boolean {
  return narrow.team_id !== undefined || narrow.agent_id !== undefined;
}

// Nothing for an unnarrowed read, so its key stays the one it always had.
export function narrowKey(narrow: UsageNarrow) {
  return narrowed(narrow)
    ? ([narrow.team_id ?? null, narrow.agent_id ?? null] as const)
    : ([] as const);
}

export function narrowQuery(narrow: UsageNarrow) {
  return {
    ...(narrow.team_id === undefined ? {} : { team_id: narrow.team_id }),
    ...(narrow.agent_id === undefined ? {} : { agent_id: narrow.agent_id }),
  };
}

// Cut at the next UTC midnight so the query key stays the same all day; the
// last 24 hours at the next UTC hour, the same for that hour.
export function usagePeriod(
  days: number,
  now = new Date(),
): { readonly since: string; readonly until: string } {
  const until = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + (days === 1 ? 0 : 1),
    days === 1 ? now.getUTCHours() + 1 : 0,
  );
  return {
    since: new Date(until - days * DAY_MS).toISOString(),
    until: new Date(until).toISOString(),
  };
}

export function usageSummaryQuery(
  client: ApiClient,
  scope: UsageSummaryQuery["scope"],
  since: string,
  {
    until,
    agentId,
    teamId,
  }: { until?: string; agentId?: string; teamId?: string } = {},
) {
  return {
    queryKey: scopedKey(
      client,
      "usage-summary",
      scope,
      since,
      until,
      agentId,
      ...(teamId === undefined ? [] : [teamId]),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/usage/summary", {
          params: {
            query: {
              scope,
              since,
              ...(until === undefined ? {} : { until }),
              ...(agentId === undefined ? {} : { agent_id: agentId }),
              ...(teamId === undefined ? {} : { team_id: teamId }),
            },
          },
        }),
      ) as Promise<UsageSummaryResponse>,
    // A failure shows its retry button at once, like the home's limits.
    retry: false,
  };
}

export function duration(seconds: number, t: Translate): string {
  // A fake-model or short run lasts seconds; "0분" would read as nothing ran.
  if (seconds < 60) return t("usage.duration.seconds", { s: seconds });
  const minutes = Math.floor(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0
    ? t("usage.duration.hours", { h, m })
    : t("usage.duration.minutes", { m });
}
