import { randomUUID } from "node:crypto";
import type { ConversationTopicId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The conversation's own talk, made when there is none, however many ask. */
export async function floorTopicOf(
  db: Database,
  conversationId: string,
): Promise<ConversationTopicId> {
  // Again when a hide ended the one found between the two statements.
  for (let tries = 0; tries < 3; tries += 1) {
    await db.execute(sql`
      INSERT INTO conversation_topics (
        id, workspace_id, agent_id, conversation_id, conversation_kind, floor)
      SELECT ${randomUUID()}::uuid, c.workspace_id, c.agent_id, c.id, c.kind,
        true
      FROM conversations c WHERE c.id = ${conversationId}::uuid
      ON CONFLICT (conversation_id) WHERE floor DO NOTHING`);
    const [floor] = rowsOf<{ id: ConversationTopicId }>(
      await db.execute(sql`
        SELECT id FROM conversation_topics
        WHERE conversation_id = ${conversationId}::uuid AND floor`),
    );
    if (floor !== undefined) return floor.id;
  }
  throw new Error(`conversation ${conversationId} has no talk`);
}

/**
 * Notes the Slack DM the talk is in, as Slack just showed it: a message the
 * person wrote there, or a post of theirs from the web. Kept anew each time,
 * so that one noted before they linked another account is told from it. False
 * when the topic is a thread.
 */
export async function placeFloor(
  db: Database,
  topicId: string,
  place: { teamId: string; channelId: string },
): Promise<boolean> {
  const placed = await db.execute(sql`
    UPDATE conversation_topics SET slack_team_id = ${place.teamId},
      slack_channel_id = ${place.channelId}, slack_placed_at = now()
    WHERE id = ${topicId}::uuid AND floor
    RETURNING id`);
  return rowsOf(placed).length > 0;
}

/**
 * Ends the talk that is one of `topics`: the next message written outside a
 * thread begins another, and this one is read as a thread from here on.
 */
export async function endFloorsOf(tx: Database, topics: SQL): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_topics SET floor = false, slack_team_id = NULL,
      slack_channel_id = NULL, slack_placed_at = NULL
    WHERE floor AND id IN (${topics})`);
}
