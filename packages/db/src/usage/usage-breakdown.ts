import type { UsageBreakdownBy } from "@werft-ai/contracts";
import type { UsageSummaryFilter } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  agentReleases,
  providerUsage,
  sessionModelUsage,
  sessionPreMeteringCost,
  sessions,
} from "../schema.ts";
import { pairTokenSums } from "./cache-hour-writes.ts";
import { agentKey, teamThen } from "./usage-filter.ts";

export type BreakdownFiguresRow = {
  key: string | null;
  label: string | null;
  total: boolean;
  session_count: number;
  input_tokens: number | string;
  output_tokens: number | string;
  cache_read_input_tokens: number | string;
  cache_creation_input_tokens: number | string;
  cache_creation_1h_input_tokens: number | string;
  cost_usd: string;
};

// Every model a session called, from the per-session rollup the period's
// `pairs` select; the cost from before proxy metering is the null row. The
// totals' count and cost are the sessions'.
export function breakdownByModel(inPeriod: SQL, pairs: SQL, preMetered: SQL) {
  return sql`
    WITH picked AS (
      SELECT count(*) AS session_count, sum(${sessions.costUsd}) AS cost_usd
      FROM ${sessions}
      WHERE ${inPeriod}
    ),
    models AS (
      SELECT ${sessionModelUsage.model} AS model, count(*) AS session_count,
             ${pairTokenSums}, sum(${sessionModelUsage.costUsd}) AS cost_usd
      FROM ${sessionModelUsage}
      WHERE ${pairs}
      GROUP BY ${sessionModelUsage.model}
    ),
    pre AS (
      SELECT count(*) AS session_count, sum(${sessionPreMeteringCost.costUsd}) AS cost_usd
      FROM ${sessionPreMeteringCost}
      WHERE ${preMetered}
    ),
    grouped AS (
      SELECT model AS key, false AS total, session_count, input_tokens, output_tokens,
             cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, cost_usd
      FROM models
      UNION ALL
      SELECT NULL, false, session_count, 0, 0, 0, 0, 0, cost_usd
      FROM pre
      WHERE session_count > 0
      UNION ALL
      SELECT NULL, true, picked.session_count,
             coalesce(sum(models.input_tokens), 0), coalesce(sum(models.output_tokens), 0),
             coalesce(sum(models.cache_read_input_tokens), 0),
             coalesce(sum(models.cache_creation_input_tokens), 0), coalesce(sum(models.cache_creation_1h_input_tokens), 0),
             coalesce(picked.cost_usd, 0)
      FROM picked
      LEFT JOIN models ON TRUE
      GROUP BY picked.session_count, picked.cost_usd
    )
    SELECT key, key AS label, total, session_count::int AS session_count,
           input_tokens, output_tokens, cache_read_input_tokens,
           cache_creation_input_tokens, cache_creation_1h_input_tokens, cost_usd::text AS cost_usd
    FROM grouped
    ORDER BY grouped.cost_usd DESC, key NULLS LAST`;
}

export type UnknownPriceGroupRow = {
  key: string | null;
  total: boolean;
  call_count: number;
  tokens: number | string;
};

// The same sessions' calls of unknown price under the breakdown's key: the
// model the proxy recorded, or what the session counts under; the total row
// is the GROUPING SETS () one. The rows are few
// (provider_usage_session_price_unknown_idx holds them alone).
export function unknownPriceByKey(
  filter: UsageSummaryFilter,
  inPeriod: SQL,
  by: UsageBreakdownBy,
) {
  const key = {
    model: sql`${providerUsage.model}`,
    agent: agentKey(filter, sql`${agentReleases.agentId}`),
    user: sql`${sessions.createdByUserId}`,
    team: sql`tp.team_id`,
  }[by];
  return sql`
    SELECT ${key}::text AS key, grouping(${key}) = 1 AS total,
           count(*)::int AS call_count,
           coalesce(sum(${providerUsage.inputTokens} + ${providerUsage.outputTokens}
             + ${providerUsage.cacheCreationInputTokens} + ${providerUsage.cacheReadInputTokens}), 0) AS tokens
    FROM ${providerUsage}
    JOIN ${sessions} ON ${sessions.id} = ${providerUsage.sessionId}
    LEFT JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
    ${by === "team" ? teamThen(sql`${agentReleases.agentId}`, sql`${sessions}.created_at`) : sql``}
    WHERE ${providerUsage.priceUnknown} AND ${inPeriod}
    GROUP BY GROUPING SETS ((${key}), ())`;
}

export function figuresOf(
  row: BreakdownFiguresRow,
  unknown: UnknownPriceGroupRow[],
) {
  const hit = unknown.find(
    (group) => group.total === row.total && group.key === row.key,
  );
  return {
    unknownPrice: {
      callCount: hit?.call_count ?? 0,
      tokens: Number(hit?.tokens ?? 0),
    },
    sessionCount: row.session_count,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadInputTokens: Number(row.cache_read_input_tokens),
    cacheCreationInputTokens: Number(row.cache_creation_input_tokens),
    cacheCreation1hInputTokens: Number(row.cache_creation_1h_input_tokens),
    costUsd: row.cost_usd,
  };
}
