import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  afterTurnResultOf,
  afterTurnResultSays,
  afterTurnResults,
  afterTurnTelling,
  backgroundEndMark,
  expression,
  fromSessions,
  heldWith,
  sessionAlias,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { showsProgressMessage, toldInThread } from "./link-posting.ts";

/**
 * The results a post of after-turn result `r` of turn `tt`, told as
 * `r.telling`, tells in the thread of link `l` where the work was stopped
 * before it ended; else NULL.
 */
export const heldInThread = () =>
  sql`CASE WHEN r.telling = 'stopped' THEN (SELECT ${heldWith(
    "e",
    sql`EXISTS (
      SELECT 1 FROM slack_outbox h
      WHERE h.dedupe_key = 'after_turn:' || l.id || ':' || tt.sequence
        || ':' || le.source_sequence)`,
  )} FROM events e WHERE e.id = r.id) END`;

/**
 * Whether the thread's progress message says, by itself, that the background
 * work of `sessionId` was stopped: only what the agent left on was, after the
 * whole result was told, which is no news to post.
 */
export async function progressSaysLeftOnStopped(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const s = sessionAlias("sessions");
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 ${fromSessions("sessions")}
        JOIN session_links l ON l.session_id = ${s}.id
        WHERE ${s}.id = ${sessionId}::uuid
          AND ${showsProgressMessage(sql.raw("l"))}
          AND ${backgroundEndMark(s, expression(sql`${s}.id`))} LIKE '%:left_on'
        LIMIT 1`),
    ).length > 0
  );
}

/**
 * Whether a post of what the agent said before `turnRowId`'s background work
 * was stopped says, in the thread, that it was: no other line is needed.
 */
export async function heldWordsSayStopped(
  tx: Database,
  { sessionId, turnRowId }: { sessionId: string; turnRowId: number },
): Promise<boolean> {
  const link = sql.raw("l");
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 ${afterTurnResults("e", "et")}
        JOIN session_links l ON l.session_id = e.session_id
        WHERE ${afterTurnResultOf("e", expression(sql`${sessionId}::uuid`), "0")}
          AND e.turn_id = ${turnRowId}
          AND ${afterTurnResultSays("e")}
          AND ${afterTurnTelling("e", toldInThread(link))} = 'stopped'
        LIMIT 1`),
    ).length > 0
  );
}
