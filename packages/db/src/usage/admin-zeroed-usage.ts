import type { AdminZeroedUsageRecord } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { lateReportJoin } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { conversationCalls, providerUsage } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

const lateReport = lateReportJoin(sql`${conversationCalls.id}`);

/**
 * The calls marked `admin_zeroed` among the sessions' calls `sessionCalls`
 * picks and the conversation calls `talk` picks, under the model each
 * request named. A conversation call an operator resolved before its report
 * counts the report's tokens; a released one never ran.
 */
export async function adminZeroedUsageIn(
  db: Database,
  where: { sessionCalls: SQL; talk: SQL },
): Promise<AdminZeroedUsageRecord> {
  const models = rowsOf<{ model: string; call_count: number; tokens: string }>(
    await db.execute(sql`
      WITH zeroed AS (
        SELECT coalesce(${providerUsage.requestModel}, ${providerUsage.model}) AS model,
               ${providerUsage.inputTokens} + ${providerUsage.outputTokens}
               + ${providerUsage.cacheCreationInputTokens} + ${providerUsage.cacheReadInputTokens} AS tokens
        FROM ${providerUsage}
        WHERE ${providerUsage.adminZeroed} AND ${where.sessionCalls}
        UNION ALL
        SELECT ${conversationCalls.model},
               coalesce(late_report.reported_tokens, ${conversationCalls.tokens}, 0)
        FROM ${conversationCalls} ${lateReport.join}
        WHERE ${conversationCalls.adminZeroed}
          AND ${conversationCalls.state} <> 'released' AND ${where.talk}
      )
      SELECT model, count(*)::int AS call_count, sum(tokens)::text AS tokens
      FROM zeroed GROUP BY model ORDER BY sum(tokens) DESC, model`),
  ).map((row) => ({
    model: row.model,
    callCount: Number(row.call_count),
    tokens: Number(row.tokens),
  }));
  return {
    callCount: models.reduce((sum, row) => sum + row.callCount, 0),
    tokens: models.reduce((sum, row) => sum + row.tokens, 0),
    models,
  };
}
