import { randomUUID } from "node:crypto";
import type { RearmBlock } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { ofSessionThread } from "./follow-up-wake.ts";
import { lockFollowUpThread } from "./follow-ups.ts";

// The follow-ups that starting a session over ended: listed under it, and
// set again as whoever asks.

export type RestartedFollowUp = {
  id: string;
  endedAt: Date;
  until: Date;
  block: RearmBlock | null;
};

/** What keeps follow-up `f`, ended by a restart, from being set again. */
const followUpBlock = sql<RearmBlock | null>`CASE
  WHEN EXISTS (SELECT 1 FROM conversation_follow_ups again
    WHERE again.rearmed_from = f.id) THEN 'rearmed'
  WHEN f.due_at <= now() THEN 'past'
  WHEN f.note IS NULL THEN 'note_deleted'
  WHEN EXISTS (SELECT 1 FROM conversation_follow_ups open
    WHERE open.agent_id = f.agent_id AND open.topic_id = f.topic_id
      AND open.state IN ('pending', 'held')) THEN 'taken'
END`;

/** The follow-ups of the session's thread its restarts ended. */
export async function restartedFollowUps(
  db: Database,
  sessionId: string,
): Promise<RestartedFollowUp[]> {
  return rowsOf<{
    id: string;
    ended_at: Date | string;
    due_at: Date | string;
    block: RearmBlock | null;
  }>(
    await db.execute(sql`
      SELECT f.id::text AS id, f.ended_at, f.due_at, ${followUpBlock} AS block
      FROM conversation_follow_ups f
      WHERE f.end_reason = 'restarted' AND ${ofSessionThread("f", sessionId)}
      ORDER BY f.due_at, f.id`),
  ).map((row) => ({
    id: row.id,
    endedAt: new Date(row.ended_at),
    until: new Date(row.due_at),
    block: row.block,
  }));
}

/**
 * Sets a follow-up a restart ended again, for the person asking: a new row
 * with its time and its note, which leaves the ended one. Null when the
 * session's thread has none of that id.
 */
export async function rearmFollowUp(
  tx: Database,
  input: { sessionId: string; id: string; userId: string },
): Promise<{ block: RearmBlock } | { id: string } | null> {
  const [row] = rowsOf<{ topic_id: string }>(
    await tx.execute(sql`
      SELECT f.topic_id::text AS topic_id FROM conversation_follow_ups f
      WHERE f.id = ${input.id}::uuid AND f.end_reason = 'restarted'
        AND ${ofSessionThread("f", input.sessionId)}
      FOR UPDATE OF f`),
  );
  if (row === undefined) return null;
  await tx.execute(lockFollowUpThread(row.topic_id));
  const [now] = rowsOf<{ block: RearmBlock | null }>(
    await tx.execute(sql`
      SELECT ${followUpBlock} AS block FROM conversation_follow_ups f
      WHERE f.id = ${input.id}::uuid`),
  );
  if (now === undefined) throw new Error("the ended follow-up is not there");
  if (now.block !== null) return { block: now.block };
  const id = randomUUID();
  await tx.execute(sql`
    INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
      conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
      source_ts, due_at, note, state, rearmed_from)
    SELECT ${id}::uuid, workspace_id, agent_id, conversation_id, topic_id,
      armed_turn_id, 'user', ${input.userId}, source_ts, due_at, note,
      'pending', id
    FROM conversation_follow_ups WHERE id = ${input.id}::uuid`);
  await tx.execute(sql`
    UPDATE conversation_follow_ups SET note = NULL
    WHERE id = ${input.id}::uuid`);
  return { id };
}
