import type { WorkerFence } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts } from "../schema.ts";
import { acquireFence } from "./fence.ts";
import type { Expression } from "./session-fragments.ts";

/**
 * Records that the attempt's restore is long at fetching history, or that it
 * stopped. Nothing under a fence it lost: what it says is of no session then.
 */
export async function recordHistoryFetch(
  db: Database,
  fence: WorkerFence,
  fetching: boolean,
): Promise<void> {
  const kept = await db.transaction(async (tx) => {
    if ((await acquireFence(tx, fence)).outcome !== "ok") return false;
    await tx
      .update(attempts)
      .set({ historyFetchSince: fetching ? DB_NOW : null })
      .where(eq(attempts.id, fence.attemptId));
    return true;
  });
  if (kept) await notifyAfterCommit(db, "session_events", fence.sessionId);
}

// Only while that attempt starts and holds its lease: a worker that went
// without a word, and one whose engine runs by now, fetch nothing.
const fetchesNow = () =>
  and(
    isNotNull(attempts.historyFetchSince),
    inArray(attempts.state, ["allocated", "starting"]),
    sql`${attempts.leaseExpiresAt} > clock_timestamp()`,
  ) as SQL;

/** Since when each of `ids` is long at fetching history, for those that are. */
export async function historyFetches(
  db: Database,
  ids: readonly string[],
): Promise<Map<string, Date>> {
  const rows = await db
    .select({ id: attempts.sessionId, since: attempts.historyFetchSince })
    .from(attempts)
    .where(and(inArray(attempts.sessionId, [...ids]), fetchesNow()));
  return new Map(
    rows.flatMap(({ id, since }) => (since ? [[id, since] as const] : [])),
  );
}

/** Whether `session` is long at fetching history now, as `historyFetches`. */
export const fetchesHistory = (session: Expression) =>
  sql`EXISTS (SELECT 1 FROM ${attempts}
    WHERE ${attempts.sessionId} = ${session} AND ${fetchesNow()})`;
