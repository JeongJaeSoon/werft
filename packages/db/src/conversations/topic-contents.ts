import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { dropWebAddressesOfTopics } from "../sessions/index.ts";
import { proposalOfHidden } from "./hidden-conversations.ts";
import { dropTopicSummariesOfTopics } from "./topic-summaries.ts";

/**
 * The ids of the look-around proposals made of a post in the hidden thread.
 * Asked before the thread's messages go, as those tell which posts were in it.
 */
export const proposalsOfHidden = (hiddenId: string): SQL => sql`(
  SELECT p.id FROM task_proposals p
  WHERE ${proposalOfHidden(sql`hc.id = ${hiddenId}::uuid`)})`;

/**
 * Deletes what the topics `topics` names hold, for a deletion of their
 * conversation with `sessionIds`: each turn with all it read, proposed and
 * waited for, each message taken in, which posts were, and the web addresses
 * met. The topics stay: they hold no words, and are how the cost of their
 * model calls is known to be of a hidden conversation. Whatever points at an
 * input goes before.
 */
export async function deleteTopicContents(
  tx: Database,
  topics: SQL,
  sessionIds: readonly string[],
): Promise<void> {
  const turns = sql`(SELECT ct.id FROM conversation_turns ct
    WHERE ct.topic_id IN (${topics}))`;
  await dropTopicSummariesOfTopics(tx, topics);
  await dropWebAddressesOfTopics(tx, topics);
  await tx.execute(sql`
    DELETE FROM conversation_message_threads
    WHERE floor_topic_id IN (${topics})`);
  await tx.execute(sql`
    DELETE FROM conversation_engagements
    WHERE conversation_turn_id IN ${turns}
      OR session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[])`);
  await tx.execute(sql`
    DELETE FROM conversation_inputs WHERE topic_id IN (${topics})`);
  await tx.execute(sql`
    DELETE FROM conversation_turns WHERE topic_id IN (${topics})`);
}
