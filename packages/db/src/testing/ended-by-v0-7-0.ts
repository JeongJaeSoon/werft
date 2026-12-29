// Test fixtures only: a pass of v0.7.0's Slack role over the web turns, which
// a rollback runs over a newer version's turns. Its two statements are that
// version's own. Between them it opens no session and hands on no message; an
// answer in a DM's talk, which has no thread, it posts nowhere.
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The turns it marked ended. */
export async function endedByV070(db: Database): Promise<string[]> {
  const due = rowsOf<{ id: string; waits: boolean }>(
    await db.execute(sql`
      SELECT t.id, (
        t.slack_installation_id IS NULL
        AND t.state = 'decided' AND t.decision = 'reply'
        AND EXISTS (
          SELECT 1 FROM conversation_topics mt
          JOIN conversation_inputs mi ON mi.topic_id = mt.id
          WHERE mt.id = t.topic_id AND mt.slack_thread_ts IS NULL
            AND mi.requester_kind = 'user'
            AND mi.slack_mirror = 'pending' AND mi.slack_ts IS NULL
            AND (NOT EXISTS (SELECT 1 FROM slack_outbox mo WHERE mo.input_id = mi.id)
              OR EXISTS (SELECT 1 FROM slack_outbox mo WHERE mo.input_id = mi.id
                AND mo.status IN ('pending', 'sending'))))) AS waits
      FROM conversation_turns t
      WHERE t.slack_status_reset_at IS NULL
        AND t.slack_installation_id IS NULL
        AND t.origin = 'm2'
        AND t.requester_kind = 'user'
        AND t.state = 'decided'
      ORDER BY waits, t.created_at
      LIMIT 50`),
  );
  const ended = due.filter(({ waits }) => !waits).map(({ id }) => id);
  for (const id of ended) {
    await db.execute(sql`
      UPDATE conversation_turns SET slack_status_reset_at = now()
      WHERE id = ${id}::uuid AND slack_status_reset_at IS NULL`);
  }
  return ended;
}
