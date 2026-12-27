import { LONG_WAIT_MINUTES } from "@werft-ai/contracts";
import { and, eq, exists, min, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, pendingRequests, sessions, turns } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import {
  actionableNow,
  actionableOfSession,
  publicStatusOfSessionIs,
} from "./pending-status.ts";

export const FINISHED = ["completed"] as const;
// `interrupted` is not among them: a turn a person stopped, one that gave up
// its place and a long one cut in parts all end so.
export const FAILED = ["failed", "outcome_unknown"] as const;

/**
 * Whether the outer query's `sessions` row is at rest and the last of its
 * turns to end did so at or after `since`, as one of `statuses`. A turn
 * cancelled before it ran is not the last. Reads from the turns ended since.
 */
export function restsSince(
  db: Database,
  statuses: readonly string[],
  since: string,
): SQL {
  return and(
    or(
      publicStatusOfSessionIs(db, "idle"),
      publicStatusOfSessionIs(db, "failed"),
      publicStatusOfSessionIs(db, "stopped"),
    ),
    sql`${sessions.id} IN (SELECT dt.session_id FROM ${turns} dt
      WHERE dt.ended_at >= ${since}::timestamptz
        AND dt.status IN (${sqlLiterals(statuses)})
        AND NOT EXISTS (SELECT 1 FROM ${turns} lt
          WHERE lt.session_id = dt.session_id AND lt.sequence > dt.sequence
            AND lt.ended_at IS NOT NULL AND lt.status <> 'cancelled'))`,
  ) as SQL;
}

/**
 * Whether the outer query's `sessions` row asked a person since `since`; null
 * when no time is given.
 */
export const askedPersonSince = (since: string | undefined) =>
  since === undefined
    ? sql<null>`NULL`
    : sql<boolean>`EXISTS (SELECT 1 FROM ${pendingRequests} ap WHERE ap.session_id = ${sessions.id} AND ap.created_at >= ${since}::timestamptz)`;

/** When the outer query's `sessions` row asked the oldest of what it waits on. */
export const oldestOpenRequestAt = (db: Database) =>
  sql`(${db
    .select({ at: min(pendingRequests.createdAt) })
    .from(pendingRequests)
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(and(eq(pendingRequests.sessionId, sessions.id), actionableNow()))})`;

/** Whether an open request of the outer query's `sessions` row waits too long. */
export const waitsLong = (db: Database): SQL =>
  and(
    publicStatusOfSessionIs(db, "needs_input"),
    exists(
      actionableOfSession(
        db,
        undefined,
        sql`${pendingRequests.createdAt} < statement_timestamp() - make_interval(mins => ${LONG_WAIT_MINUTES}::int)`,
      ),
    ),
  ) as SQL;
