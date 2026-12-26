import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { providerUsage, sessionModelUsage } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// What the provider_usage trigger would have summed into a pair's 1-hour
// cache writes: every call of the session and model, capped as it caps.
export const callsCacheHourWrites = (sessionId: SQL, model: SQL) => sql`(
  SELECT LEAST(coalesce(sum(${providerUsage.cacheCreation1hInputTokens}), 0), 9007199254740991)::bigint
  FROM ${providerUsage}
  WHERE ${providerUsage.sessionId} = ${sessionId} AND ${providerUsage.model} = ${model})`;

/**
 * The token columns of the session_model_usage rows a query selects, summed.
 * A pair the start pass has not filled reads its calls' sum instead of its
 * null 1-hour writes, so the sums are the same before and after the pass.
 */
export const pairTokenSums = sql`sum(${sessionModelUsage.inputTokens}) AS input_tokens,
  sum(${sessionModelUsage.outputTokens}) AS output_tokens,
  sum(${sessionModelUsage.cacheReadInputTokens}) AS cache_read_input_tokens,
  sum(${sessionModelUsage.cacheCreationInputTokens}) AS cache_creation_input_tokens,
  sum(coalesce(${sessionModelUsage.cacheCreation1hInputTokens}, ${callsCacheHourWrites(
    sql`${sessionModelUsage.sessionId}`,
    sql`${sessionModelUsage.model}`,
  )})) AS cache_creation_1h_input_tokens`;

const FILL_BATCH = 500;

/**
 * Fills the 1-hour cache writes of the pairs from before the column with
 * their calls' sum. Run at each host start, a batch per transaction so no
 * pair stays locked for long; a filled pair is not found again. The pairs
 * are locked before a second statement sums, so a call committed while the
 * lock waited is in the sum, and one inserted after it adds to the filled
 * value once its trigger gets the lock.
 */
export async function fillCacheHourWrites(db: Database): Promise<number> {
  let filled = 0;
  for (;;) {
    const count = await db.transaction(async (tx) => {
      const pairs = rowsOf<{ session_id: string; model: string }>(
        await tx.execute(sql`
          SELECT session_id, model FROM session_model_usage
          WHERE cache_creation_1h_input_tokens IS NULL
          LIMIT ${FILL_BATCH}
          -- Waits for a pair a call holds rather than skipping it, so a
          -- short batch means none is left.
          FOR UPDATE`),
      );
      if (pairs.length === 0) return 0;
      await tx.execute(sql`
        UPDATE session_model_usage AS pair
        SET cache_creation_1h_input_tokens = ${callsCacheHourWrites(
          sql`pair.session_id`,
          sql`pair.model`,
        )}
        FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb)
          AS picked(session_id uuid, model text)
        WHERE pair.session_id = picked.session_id AND pair.model = picked.model`);
      return pairs.length;
    });
    filled += count;
    if (count < FILL_BATCH) return filled;
  }
}
