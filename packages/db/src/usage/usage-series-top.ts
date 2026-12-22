import type { UsageSeriesTopKind } from "@werft-ai/contracts";
import type { UsageSeriesSplit } from "@werft-ai/platform";
import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import {
  agents,
  conversationCalls,
  sessionModelUsage,
  sessionPreMeteringCost,
  sessions,
} from "../schema.ts";

/**
 * The rollup rows (`session_model_usage`, `session_pre_metering_cost`) of
 * the sessions a read counts. The installation's are the period's alone;
 * anyone else's go through their sessions.
 */
export function rollupOfPeriod(
  period: { since: SQL; until: SQL; started: SQL | undefined },
  inPeriod: SQL,
) {
  return (createdAt: AnyColumn, sessionId: AnyColumn) =>
    sql`${createdAt} >= ${period.since} AND ${createdAt} < ${period.until} AND ${
      period.started
        ? sql`${sessionId} IN (SELECT ${sessions.id} FROM ${sessions} WHERE ${inPeriod})`
        : sql`TRUE`
    }`;
}

/** Where one key of a split is read: the breakdown's `breakdownKeys`. */
export type SeriesSplitKey = {
  session: SQL;
  sessionFrom: SQL;
  talk: SQL;
  talkFrom: SQL;
  label: SQL;
  named: SQL;
};

export type SeriesTopRow = {
  top: string[];
  rest: string;
  keys:
    | {
        key: string | null;
        label: string | null;
        kind: UsageSeriesTopKind;
        cost_usd: string;
      }[]
    | null;
};

/** One bucket's top and rest, its keys in the period's order (row 0's). */
export function seriesPart(rows: SeriesTopRow[] | undefined, index: number) {
  const row = rows?.[index];
  if (rows === undefined || row === undefined) return {};
  const keys = rows[0]?.keys ?? [];
  if (row.top.length !== keys.length)
    throw new Error("usage series split read a bucket off its keys");
  return {
    top: keys.map((key, at) => ({ key: key.key, costUsd: row.top[at] ?? "0" })),
    restCostUsd: row.rest,
  };
}

/**
 * Each series bucket's cost (the sessions' plus the conversation calls')
 * split into the `top` keys of the whole period and the rest, one row per
 * bucket in the series' order. Every key's cost per bucket is read once,
 * and the top and the rest both sum those rows, so neither is ever below 0
 * and the two add up to the bucket. The keys are ranked once over the
 * period, largest cost first, then by key with the null key last, so every
 * bucket names the same ones. By model a session counts under each model
 * its metered calls used (the per-model rollup of provider_usage), the cost
 * from before proxy metering under the null key, and a call under the model
 * it called; there the two add up only as far as the rollup matches the
 * sessions' cost.
 */
export function seriesTop(read: {
  split: UsageSeriesSplit;
  // Undefined by model.
  key: SeriesSplitKey | undefined;
  bucketOf: (createdAt: AnyColumn) => SQL;
  slots: SQL;
  inPeriod: SQL;
  rollup: (createdAt: AnyColumn, sessionId: AnyColumn) => SQL;
  talk: { from: SQL; cost: SQL; where: SQL };
}): SQL {
  const { key, bucketOf, talk } = read;
  const parts =
    key === undefined
      ? sql`
        SELECT ${bucketOf(sessionModelUsage.sessionCreatedAt)} AS day,
               ${sessionModelUsage.model} AS group_key, ${sessionModelUsage.costUsd} AS cost
        FROM ${sessionModelUsage}
        WHERE ${read.rollup(sessionModelUsage.sessionCreatedAt, sessionModelUsage.sessionId)}
        UNION ALL
        SELECT ${bucketOf(sessionPreMeteringCost.sessionCreatedAt)}, NULL, ${sessionPreMeteringCost.costUsd}
        FROM ${sessionPreMeteringCost}
        WHERE ${read.rollup(sessionPreMeteringCost.sessionCreatedAt, sessionPreMeteringCost.sessionId)}
        UNION ALL
        SELECT ${bucketOf(conversationCalls.createdAt)}, ${conversationCalls.model}, ${talk.cost}
        FROM ${talk.from}
        WHERE ${talk.where}`
      : sql`
        SELECT ${bucketOf(sessions.createdAt)} AS day, ${key.session} AS group_key,
               ${sessions.costUsd} AS cost
        FROM ${key.sessionFrom}
        WHERE ${read.inPeriod}
        UNION ALL
        SELECT ${bucketOf(conversationCalls.createdAt)}, ${key.talk}, ${talk.cost}
        FROM ${key.talkFrom}
        WHERE ${talk.where}`;
  const label = key === undefined ? sql`keyed.group_key` : key.label;
  const deleted =
    read.split.by === "agent"
      ? sql`${agents.deletedAt} IS NOT NULL`
      : sql`FALSE`;
  return sql`
    WITH split AS (${parts}),
    per AS (
      SELECT day, group_key, coalesce(sum(cost), 0) AS cost
      FROM split
      GROUP BY day, group_key
    ),
    picked AS (
      SELECT group_key, sum(cost) AS cost,
             row_number() OVER (
               ORDER BY sum(cost) DESC, group_key::text COLLATE "C" NULLS LAST
             ) AS rank
      FROM per
      GROUP BY group_key
      ORDER BY rank
      LIMIT ${read.split.top}
    ),
    days AS (${read.slots})
    SELECT coalesce((
             SELECT array_agg(coalesce(per.cost, 0)::text ORDER BY picked.rank)
             FROM picked
             LEFT JOIN per ON per.day = days.start
               AND per.group_key IS NOT DISTINCT FROM picked.group_key
           ), '{}') AS top,
           coalesce((
             SELECT sum(per.cost) FROM per
             WHERE per.day = days.start AND NOT EXISTS (
               SELECT 1 FROM picked
               WHERE picked.group_key IS NOT DISTINCT FROM per.group_key)
           ), 0)::text AS rest,
           (SELECT json_agg(json_build_object(
                     'key', keyed.group_key::text, 'label', ${label},
                     'kind', CASE WHEN keyed.group_key IS NULL THEN 'none'
                                  WHEN ${deleted} THEN 'deleted' ELSE 'key' END,
                     'cost_usd', keyed.cost::text) ORDER BY keyed.rank)
            FROM picked keyed ${key?.named ?? sql``}) AS keys
    FROM days
    ORDER BY days.start`;
}
