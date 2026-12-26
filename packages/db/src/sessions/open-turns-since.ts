import { and, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { controlIntents, turns } from "../schema.ts";

/**
 * Since when each session has worked on what it does now: its running turn's
 * start, or for one still queued, when it was asked for. `stopping`: all it
 * has left was asked to stop, and is only yet to end.
 */
export async function openTurnsSince(
  db: Database,
  sessionIds: readonly string[],
): Promise<Map<string, { since: Date; stopping: boolean }>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .select({
      sessionId: turns.sessionId,
      since: sql<
        Date | string
      >`min(coalesce(${turns.startedAt}, ${turns.createdAt}))`,
      stopping: sql<boolean>`bool_and(EXISTS (
        SELECT 1 FROM ${controlIntents} asked
        WHERE asked.target_turn_id = ${turns}.id AND asked.kind = 'interrupt'))`,
    })
    .from(turns)
    .where(
      and(inArray(turns.sessionId, [...sessionIds]), isNull(turns.endedAt)),
    )
    .groupBy(turns.sessionId);
  return new Map(
    rows.map((row) => [
      row.sessionId,
      { since: new Date(row.since), stopping: row.stopping },
    ]),
  );
}
