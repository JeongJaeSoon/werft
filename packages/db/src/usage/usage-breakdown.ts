import type { UsageBreakdownBy } from "@werft-ai/contracts";
import type { UsageSummaryFilter, UsageTotalsFilter } from "@werft-ai/platform";
import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import {
  agentReleases,
  conversationCalls,
  providerUsage,
  sessionModelUsage,
  sessionPreMeteringCost,
  sessions,
} from "../schema.ts";
import { sessionPart } from "../sessions/index.ts";
import { pairTokenSums } from "./cache-hour-writes.ts";
import { talkFrom, talkUnpriced } from "./talk-cost.ts";
import { agentKey } from "./usage-filter.ts";
import type { UsageParts } from "./usage-parts.ts";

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

// Every model a session called, from the per-session rollup of `parts`; the
// cost from before proxy metering is the null row. The totals' count and cost
// are the sessions'.
export function breakdownByModel(parts: UsageParts) {
  return sql`
    WITH picked AS (
      SELECT count(*) FILTER (WHERE ${sessionPart.made}) AS session_count,
             sum(${sessionPart.costUsd}) AS cost_usd
      FROM ${parts.sessions}
    ),
    models AS (
      SELECT ${sessionModelUsage.model} AS model,
             count(*) FILTER (WHERE part_made) AS session_count,
             ${pairTokenSums}, sum(${sessionModelUsage.costUsd}) AS cost_usd
      FROM ${parts.pairs}
      GROUP BY ${sessionModelUsage.model}
    ),
    pre AS (
      SELECT count(*) AS session_count, sum(${sessionPreMeteringCost.costUsd}) AS cost_usd
      FROM ${sessionPreMeteringCost}
      WHERE ${parts.madeOf(sessionPreMeteringCost.sessionCreatedAt, sessionPreMeteringCost.sessionId)}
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

// What a call of unknown price counts under: the model the proxy recorded,
// or what its session does.
const unknownPriceKey = (filter: UsageTotalsFilter, by: UsageBreakdownBy) =>
  ({
    model: sql`${providerUsage.model}`,
    agent: agentKey(filter, sql`${agentReleases.agentId}`),
    user: sql`${sessions.createdByUserId}`,
    team: sessionPart.teamId,
  })[by];

const callTokens = sql`(${providerUsage.inputTokens} + ${providerUsage.outputTokens}
  + ${providerUsage.cacheCreationInputTokens} + ${providerUsage.cacheReadInputTokens})`;

// provider_usage_session_price_unknown_idx holds these rows alone. The planner
// reads a short period's through its sessions, and all of them for a long one,
// where that is cheaper.
const unknownPriceCalls = (parts: UsageParts) => sql`
    FROM ${providerUsage}
    JOIN ${parts.sessions} ON ${parts.call}
    LEFT JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
    WHERE ${providerUsage.priceUnknown}`;

// The same sessions' calls of unknown price under the breakdown's key; the
// total row is the GROUPING SETS () one. `agentId` keeps one agent's.
export function unknownPriceByKey(
  filter: UsageTotalsFilter,
  parts: UsageParts,
  by: UsageBreakdownBy,
  agentId?: string,
) {
  const key = unknownPriceKey(filter, by);
  return sql`
    SELECT ${key}::text AS key, grouping(${key}) = 1 AS total,
           count(*)::int AS call_count, coalesce(sum(${callTokens}), 0) AS tokens
    ${unknownPriceCalls(parts)}
      AND ${agentId === undefined ? sql`TRUE` : sql`${agentReleases.agentId} = ${agentId}::uuid`}
    GROUP BY GROUPING SETS ((${key}), ())`;
}

export type UnknownPriceBucketRow = {
  /** The bucket's place in the series, from 0. */
  at: number;
  key: string | null;
  call_count: number;
  tokens: number | string;
};

/** The same calls per bucket of a series and, with a split, per its key. */
export function unknownPriceByBucket(
  filter: UsageSummaryFilter,
  parts: UsageParts,
  by: UsageBreakdownBy | undefined,
  span: { key: (createdAt: AnyColumn) => SQL; slots: SQL },
) {
  const key = by === undefined ? sql`NULL` : unknownPriceKey(filter, by);
  return countedPerBucket(
    sql`
      SELECT ${span.key(sessions.createdAt)} AS day, ${key}::text AS key,
             ${callTokens} AS tokens
      ${unknownPriceCalls(parts)}`,
    span.slots,
  );
}

/**
 * The conversation calls of unknown price, likewise. `counted` is what the
 * series picks its conversation cost by, so no call counts here whose cost
 * is not in that figure; `named` is where a split other than by model reads
 * a call's key.
 */
export function unknownPriceTalkByBucket(
  counted: SQL,
  by: UsageBreakdownBy | undefined,
  named: { talk: SQL; talkFrom: SQL } | undefined,
  span: { key: (createdAt: AnyColumn) => SQL; slots: SQL },
) {
  const key =
    named?.talk ??
    (by === "model" ? sql`${conversationCalls.model}` : sql`NULL`);
  return countedPerBucket(
    sql`
      SELECT ${span.key(conversationCalls.createdAt)} AS day, ${key}::text AS key,
             coalesce(${conversationCalls.tokens}, 0) AS tokens
      FROM ${named?.talkFrom ?? talkFrom}
      WHERE ${counted} AND ${talkUnpriced}`,
    span.slots,
  );
}

const countedPerBucket = (calls: SQL, slots: SQL) => sql`
    WITH calls AS (${calls}),
    days AS (
      SELECT start, row_number() OVER (ORDER BY start) - 1 AS at
      FROM (${slots}) slots
    )
    SELECT days.at::int AS at, calls.key, count(*)::int AS call_count,
           sum(calls.tokens) AS tokens
    FROM calls JOIN days ON days.start = calls.day
    GROUP BY days.at, calls.key`;

/** The unknown-price figures of one bucket, or of one key in it. */
export function unknownPriceOfBucket(
  rows: UnknownPriceBucketRow[],
  at: number,
  key?: string | null,
) {
  const own = rows.filter(
    (row) => row.at === at && (key === undefined || row.key === key),
  );
  return {
    callCount: own.reduce((total, row) => total + row.call_count, 0),
    tokens: own.reduce((total, row) => total + Number(row.tokens), 0),
  };
}

/** The unknown-price figures of one group, or of the total row. */
export function unknownPriceOf(
  row: { key: string | null; total: boolean },
  unknown: UnknownPriceGroupRow[],
) {
  const hit = unknown.find(
    (group) => group.total === row.total && group.key === row.key,
  );
  return {
    callCount: hit?.call_count ?? 0,
    tokens: Number(hit?.tokens ?? 0),
  };
}

export function figuresOf(
  row: BreakdownFiguresRow,
  unknown: UnknownPriceGroupRow[],
) {
  return {
    unknownPrice: unknownPriceOf(row, unknown),
    sessionCount: row.session_count,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadInputTokens: Number(row.cache_read_input_tokens),
    cacheCreationInputTokens: Number(row.cache_creation_input_tokens),
    cacheCreation1hInputTokens: Number(row.cache_creation_1h_input_tokens),
    costUsd: row.cost_usd,
  };
}
