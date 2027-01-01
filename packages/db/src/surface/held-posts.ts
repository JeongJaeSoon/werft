import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  backgroundEndMark,
  expression,
  fromSessions,
  heldWith,
  sessionAlias,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { showsProgressMessage } from "./link-posting.ts";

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
