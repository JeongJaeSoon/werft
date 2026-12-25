import { and, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

/**
 * Since when each session has worked on what it does now: its running turn's
 * start, or for one still queued, when it was asked for.
 */
export async function openTurnsSince(
  db: Database,
  sessionIds: readonly string[],
): Promise<Map<string, Date>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .select({
      sessionId: turns.sessionId,
      since: sql<
        Date | string
      >`min(coalesce(${turns.startedAt}, ${turns.createdAt}))`,
    })
    .from(turns)
    .where(
      and(inArray(turns.sessionId, [...sessionIds]), isNull(turns.endedAt)),
    )
    .groupBy(turns.sessionId);
  return new Map(rows.map((row) => [row.sessionId, new Date(row.since)]));
}
