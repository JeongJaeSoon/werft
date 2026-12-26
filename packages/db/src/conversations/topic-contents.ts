import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { proposalOfHidden } from "./hidden-conversations.ts";

/**
 * Deletes the look-around proposals made of a post in the hidden thread, and
 * answers which, with their runs. Before the thread's messages go, as those
 * tell which posts were in it.
 */
export async function deleteProposalsOfHidden(
  tx: Database,
  hiddenId: string,
): Promise<{ id: string; run_id: string }[]> {
  return rowsOf(
    await tx.execute(sql`
      DELETE FROM task_proposals p
      WHERE ${proposalOfHidden(sql`hc.id = ${hiddenId}::uuid`)}
      RETURNING p.id::text AS id, p.routine_run_id::text AS run_id`),
  );
}

/**
 * Deletes what the topics `topics` names hold, for a deletion of their
 * conversation with `sessionIds`: each turn with all it read, proposed and
 * waited for, each message taken in, and which posts were. The topics stay:
 * they hold no words, and are how the cost of their model calls is known to
 * be of a hidden conversation. Whatever points at an input goes before.
 */
export async function deleteTopicContents(
  tx: Database,
  topics: SQL,
  sessionIds: readonly string[],
): Promise<void> {
  const turns = sql`(SELECT ct.id FROM conversation_turns ct
    WHERE ct.topic_id IN (${topics}))`;
  await tx.execute(sql`
    DELETE FROM conversation_engagements
    WHERE conversation_turn_id IN ${turns}
      OR session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[])`);
  await tx.execute(sql`
    DELETE FROM conversation_inputs WHERE topic_id IN (${topics})`);
  await tx.execute(sql`
    DELETE FROM conversation_turns WHERE topic_id IN (${topics})`);
}
