import type { AdminZeroedUsageRecord } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { providerUsage } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The calls marked `admin_zeroed` among the sessions' calls `sessionCalls`
 * picks, under the model each request named. Tokens are summed as
 * sessions_count_provider_tokens sums them, so the figure stays inside the
 * same sessions' token count. Conversation calls keep their mark but are
 * left out, as that token count leaves them out.
 */
export async function adminZeroedUsageIn(
  db: Database,
  sessionCalls: SQL,
): Promise<AdminZeroedUsageRecord> {
  const models = rowsOf<{
    model: string;
    call_count: number;
    tokens: number | string;
  }>(
    await db.execute(sql`
      SELECT coalesce(${providerUsage.requestModel}, ${providerUsage.model}) AS model,
             count(*)::int AS call_count,
             sum(${providerUsage.inputTokens} + ${providerUsage.outputTokens}
               + ${providerUsage.cacheCreationInputTokens} + ${providerUsage.cacheReadInputTokens}) AS tokens
      FROM ${providerUsage}
      WHERE ${providerUsage.adminZeroed} AND ${sessionCalls}
      GROUP BY 1 ORDER BY tokens DESC, model`),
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
