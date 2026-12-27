import type { HandoffId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** How long one the pass could do nothing for lets the others by. */
export const LOOK_AGAIN_MS = 15_000;

/**
 * Takes up some of the handoffs that wait for a step of the pass, `u` in
 * `which` and `joins`, and puts each behind the rest: whoever asks until none
 * is left has seen every one of them, however many can do nothing yet. One
 * that moves on is looked at again at once (`moveHandoff`). Null for no limit.
 */
export async function takeUp(
  db: Database,
  { joins = sql``, which }: { joins?: SQL; which: SQL },
  limit: number | null,
): Promise<HandoffId[]> {
  const rows = rowsOf<{ id: HandoffId }>(
    await db.execute(sql`
      WITH due AS MATERIALIZED (
        SELECT u.id FROM agent_handoffs u ${joins}
        WHERE (u.look_again_at IS NULL OR u.look_again_at <= ${DB_NOW})
          AND ${which}
        ORDER BY u.look_again_at NULLS FIRST, u.created_at, u.id
        LIMIT ${limit} FOR UPDATE OF u SKIP LOCKED)
      UPDATE agent_handoffs h SET look_again_at = ${fromDbNow(LOOK_AGAIN_MS)}
      FROM due WHERE h.id = due.id
      RETURNING h.id`),
  );
  return rows.map(({ id }) => id);
}
