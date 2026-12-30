import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  type SessionEndingParts,
  sessionAlias,
  sessionCleanedUp,
  silentSince,
  tellSilentHanded,
  toldSilent,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** Whether the worker on the handoff `handoff` is silent, as `silentSince`. */
export const handoffUnconfirmed = (handoff: SQL) => sql<boolean>`(
  ${handoff}.state = 'working' AND EXISTS (
    SELECT 1 FROM sessions s WHERE s.id = ${handoff}.receiver_session_id
      AND ${silentSince(sessionAlias("s"))} IS NOT NULL))`;

/**
 * Tells whoever asked for work handed on whose worker is silent, once for
 * each. The work itself is left as it is. Returns how many were told.
 */
export async function tellSilentHandoffs(
  db: Database,
  parts: SessionEndingParts,
  options: {
    limit: number;
    onError: (sessionId: string, error: unknown) => void;
  },
): Promise<number> {
  const due = rowsOf<{ session_id: string }>(
    await db.execute(sql`
      SELECT s.id AS session_id FROM agent_handoffs h
        JOIN sessions s ON s.id = h.receiver_session_id
      WHERE ${handoffUnconfirmed(sql`h`)}
        AND NOT ${toldSilent(sessionAlias("s"))}
        AND NOT ${sessionCleanedUp(sql`s.id`)}
      LIMIT ${options.limit}`),
  );
  let told = 0;
  for (const { session_id: sessionId } of due) {
    try {
      if (await tellSilentHanded(db, parts, sessionId)) told += 1;
    } catch (error) {
      options.onError(sessionId, error);
    }
  }
  return told;
}
