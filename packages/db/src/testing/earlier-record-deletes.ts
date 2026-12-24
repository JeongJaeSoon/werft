// Test fixtures only: a delete of a channel conversation's records as the
// releases whose command made it ran it. Each keeps that release's statements
// on the rows a later pass reads, in its order and in its one transaction, as
// the two times of a delete come from it.
import { randomUUID } from "node:crypto";
import type { DeletionRecords } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type Deleted = { conversationId: string; admin: string };

async function placeOf(tx: Database, conversationId: string) {
  const [place] = rowsOf<{
    workspace_id: string;
    agent_id: string;
    team_id: string;
    channel_id: string;
  }>(
    await tx.execute(sql`
      SELECT workspace_id, agent_id, team_id, channel_id FROM conversations
      WHERE id = ${conversationId}::uuid FOR UPDATE`),
  );
  if (place === undefined) throw new Error("no such conversation");
  return place;
}

const removed = async (tx: Database, statement: SQL) =>
  rowsOf(await tx.execute(statement)).length;

async function markAndReceipt(
  tx: Database,
  { conversationId, admin }: Deleted,
  workspaceId: string,
  counts: Record<string, number>,
) {
  await tx.execute(sql`
    UPDATE conversations
    SET records_deleted_at = now(), records_deleted_by_user_id = ${admin}::uuid
    WHERE id = ${conversationId}::uuid`);
  await tx.execute(sql`
    INSERT INTO receipts (id, owner_id, operation, target_ref, status, result, actor)
    VALUES (${randomUUID()}::uuid, ${workspaceId}, 'delete_conversation_records',
      ${JSON.stringify({
        resource: { kind: "conversation", id: conversationId },
        workspace_id: workspaceId,
      })}::jsonb, 'succeeded',
      ${JSON.stringify({
        conversation_id: conversationId,
        ...counts,
        by: "operator_cli",
      })}::jsonb,
      ${JSON.stringify({
        principal: { kind: "user", id: admin },
        actor_user_id: admin,
        agent_id: null,
      })}::jsonb)`);
}

/** Up to v0.6.16: posts, routine turns and introductions stay as they were. */
export const deleteRecordsAsV0616 = (db: Database, deleted: Deleted) =>
  db.transaction(async (tx) => {
    const c = await placeOf(tx, deleted.conversationId);
    const summaryLines = await removeSummary(tx, c);
    const turns = await removed(
      tx,
      sql`DELETE FROM conversation_turns
        WHERE conversation_id = ${deleted.conversationId}::uuid AND origin = 'm2'
        RETURNING id`,
    );
    await markAndReceipt(tx, deleted, c.workspace_id, {
      engagements: 0,
      summary_lines: summaryLines,
      buffered: 0,
      turns,
      marked: 0,
    });
  });

/** v0.6.17: those go too, and the deletion has a record of its own time. */
export const deleteRecordsAsV0617 = (
  db: Database,
  records: DeletionRecords,
  deleted: Deleted,
) =>
  db.transaction(async (tx) => {
    const c = await placeOf(tx, deleted.conversationId);
    const summaryLines = await removeSummary(tx, c);
    const turns = await removed(
      tx,
      sql`DELETE FROM conversation_turns ct
        WHERE ct.conversation_id = ${deleted.conversationId}::uuid
          AND (ct.origin = 'm2' OR (ct.origin = 'routine_run' AND NOT EXISTS (
            SELECT 1 FROM conversation_turn_queue q
            JOIN routine_runs r ON r.id = q.input_id
            WHERE q.turn_id = ct.id AND r.state = 'open' AND r.session_id IS NULL)))
        RETURNING ct.id`,
    );
    const introductions = await removed(
      tx,
      sql`UPDATE channel_introductions c
        SET drafts = CASE WHEN c.drafts IS NOT NULL THEN '[]'::jsonb END,
          state = CASE
            WHEN c.state IN ('queued', 'turn_queued', 'posting') THEN 'withdrawn'
            ELSE c.state END,
          updated_at = now()
        WHERE c.agent_id = ${c.agent_id}::uuid AND c.channel_id = ${c.channel_id}
          AND (c.drafts <> '[]'::jsonb
            OR c.state IN ('queued', 'turn_queued', 'posting'))
          AND NOT EXISTS (SELECT 1 FROM conversation_turns t WHERE t.id = c.turn_id)
        RETURNING c.channel_id`,
    );
    const posts = await removed(
      tx,
      sql`DELETE FROM slack_outbox o
        WHERE o.agent_id = ${c.agent_id}::uuid AND o.channel_id = ${c.channel_id}
          AND o.conversation_turn_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM conversation_turns t
            WHERE t.id = o.conversation_turn_id)
        RETURNING o.id`,
    );
    await markAndReceipt(tx, deleted, c.workspace_id, {
      engagements: 0,
      summary_lines: summaryLines,
      buffered: 0,
      turns,
      posts,
      introductions,
      marked: 0,
    });
    await recordDeletion(tx, records, {
      workspace_id: c.workspace_id,
      kind: "conversation_records_deleted",
      at: await dbNow(tx),
      conversation_id: deleted.conversationId,
    });
  });

const removeSummary = async (
  tx: Database,
  c: Awaited<ReturnType<typeof placeOf>>,
) => {
  await tx.execute(sql`
    DELETE FROM channel_summaries
    WHERE (workspace_id, team_id, channel_id) =
      (${c.workspace_id}::uuid, ${c.team_id}, ${c.channel_id})`);
  return 0;
};
