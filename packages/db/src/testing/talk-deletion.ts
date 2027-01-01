// Test fixtures only: the deletion of a hidden talk or thread, its days over.
import { expect } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { endFloorsOf } from "../conversations/floor-topics.ts";
import { createPostgresSessionPurge } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresConversationDeletion } from "../surface/conversation-deletion.ts";

export type Hiding = {
  workspaceId: string;
  /** Null for a session no conversation opened. */
  topicId: string | null;
  sessionIds: string[];
};

export function talkDeletion(db: Database) {
  /**
   * Hidden as an owner's hiding leaves it: written here, so that a test is of
   * the deletion alone.
   */
  async function hidden({ workspaceId, topicId, sessionIds }: Hiding) {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO hidden_conversations (id, workspace_id, session_id, topic_id,
        slack_team_id, slack_channel_id, slack_thread_ts, state, reason,
        hider_saw, hidden_at)
      SELECT ${id}::uuid, ${workspaceId}::uuid, ${sessionIds[0] ?? null}::uuid,
        tp.id,
        CASE WHEN tp.slack_thread_ts IS NOT NULL THEN tp.slack_team_id END,
        CASE WHEN tp.slack_thread_ts IS NOT NULL THEN tp.slack_channel_id END,
        tp.slack_thread_ts, 'hidden', 'sensitive', true, now()
      FROM (SELECT ${topicId}::uuid AS id) of
      LEFT JOIN conversation_topics tp ON tp.id = of.id`);
    for (const sessionId of sessionIds) {
      await db.execute(sql`
        INSERT INTO hidden_sessions (hidden_id, session_id, relation)
        VALUES (${id}::uuid, ${sessionId}::uuid, 'own')`);
    }
    if (topicId !== null) await endFloorsOf(db, sql`${topicId}::uuid`);
    return id;
  }

  const booked = (hiddenId: string) =>
    db.execute(sql`
      UPDATE hidden_conversations SET state = 'delete_scheduled',
        delete_reason = 'personal_data', delete_after = now() + interval '7 days'
      WHERE id = ${hiddenId}::uuid`);

  const pass = () =>
    createPostgresConversationDeletion(db, "disabled").run((error) => {
      throw error;
    });

  async function deleted(hiddenId: string) {
    await booked(hiddenId);
    await db.execute(sql`
      UPDATE hidden_conversations SET delete_after = now()
      WHERE id = ${hiddenId}::uuid`);
    const first = await pass();
    const job = createPostgresSessionPurge(db, "disabled");
    for (const claim of (await job.claim()).claimed) {
      await job.finish(claim, {
        rows: await job.rows(claim.sessionId),
        objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
      });
    }
    const last = await pass();
    expect(first.finished + last.finished).toBe(1);
  }

  return {
    hidden,
    booked,
    pass,
    deleted,
    /** Its days go by, every step of it is carried out. */
    remove: async (hiding: Hiding) => deleted(await hidden(hiding)),
  };
}
