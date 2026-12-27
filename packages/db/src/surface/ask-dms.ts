import { surfaceDmKey } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The error code of a question's direct message answered before it went. */
export const ASK_ANSWERED_CODE = "answered";

/**
 * The question keyed `dedupeKey` is answered: its direct message does not go
 * any more. The ts of the one that went, for the caller to take down; null
 * for none.
 */
export async function closeAskDm(
  db: Database,
  dedupeKey: string,
): Promise<string | null> {
  const [dm] = rowsOf<{ slack_ts: string | null }>(
    await db.execute(sql`
      UPDATE slack_outbox SET
        status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END,
        error_code = CASE WHEN status = 'pending' THEN ${ASK_ANSWERED_CODE}
          ELSE error_code END,
        claim_token = NULL, lease_expires_at = NULL
      WHERE dedupe_key = ${surfaceDmKey(dedupeKey)}
        AND status IN ('pending', 'sent')
      RETURNING slack_ts`),
  );
  return dm?.slack_ts ?? null;
}
