// Test fixtures only: a session the cleanup of unused ones emptied, and a
// conversation's deletion carried out to its end.
import { sql } from "drizzle-orm";
import { createPostgresSessionPurge } from "../index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresConversationDeletion } from "../surface/conversation-deletion.ts";

async function purgeDue(db: Database) {
  const job = createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
}

/**
 * Nobody used it for long, and the purge took what it held: one that had begun
 * goes on, whoever hears of the session by then.
 */
export async function cleanedUp(db: Database, sessionId: string) {
  await db.execute(sql`UPDATE turns SET status = 'completed'
    WHERE session_id = ${sessionId}::uuid`);
  await db.execute(sql`UPDATE sessions
    SET admission_state = 'closed', status = 'stopped'
    WHERE id = ${sessionId}::uuid`);
  await db.execute(sql`
    INSERT INTO session_cleanups (session_id, state, cause, notice_id,
      period_days, last_used_at, notified_at, slack_notice, notice_settled_at,
      delete_after, deleted_at, purge_after, purge_claimed_at)
    VALUES (${sessionId}::uuid, 'purging', 'unused', gen_random_uuid(), 30,
      now() - interval '37 days', now() - interval '14 days', 'no_thread',
      now() - interval '14 days', now() - interval '7 days',
      now() - interval '7 days', now() - interval '1 minute', 'epoch')`);
  await purgeDue(db);
  const [row] = rowsOf<{ state: string }>(
    await db.execute(sql`SELECT state FROM session_cleanups
      WHERE session_id = ${sessionId}::uuid`),
  );
  if (row?.state !== "purged") throw new Error(`not purged: ${row?.state}`);
}

/** The deletion's days are over, and its passes and the purge ran. */
export async function deletionDone(db: Database, hiddenId: string) {
  await db.execute(sql`UPDATE hidden_conversations
    SET delete_after = now() - interval '1 minute'
    WHERE id = ${hiddenId}::uuid`);
  const pass = async () =>
    (
      await createPostgresConversationDeletion(db, "disabled").run((error) => {
        throw error;
      })
    ).finished;
  const early = await pass();
  await purgeDue(db);
  if (early + (await pass()) !== 1) throw new Error("not deleted");
}
