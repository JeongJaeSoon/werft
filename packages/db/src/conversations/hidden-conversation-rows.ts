import type {
  ConversationDeleteReason,
  ConversationHideReason,
  ConversationHideRequestState,
  HiddenConversationReason,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// The writes of a hiding and of the requests for one, for the module that
// hides a conversation with its sessions.

/** What a hiding or a request names: the Slack thread, a topic, a session. */
type Names = { sessionId: string | null; topicId: string | null };

export async function insertHiddenConversation(
  tx: Database,
  row: Names & {
    id: string;
    workspaceId: string;
    thread: { teamId: string; channelId: string; threadTs: string } | null;
    reason: HiddenConversationReason;
    userId: string | null;
    saw: boolean;
    at: Date;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO hidden_conversations (id, workspace_id, session_id, topic_id,
      slack_team_id, slack_channel_id, slack_thread_ts, state, reason,
      hidden_by_user_id, hider_saw, hidden_at)
    VALUES (${row.id}::uuid, ${row.workspaceId}::uuid, ${row.sessionId}::uuid,
      ${row.topicId}::uuid, ${row.thread?.teamId ?? null},
      ${row.thread?.channelId ?? null}, ${row.thread?.threadTs ?? null},
      'hidden', ${row.reason}, ${row.userId}::uuid, ${row.saw},
      ${row.at.toISOString()}::timestamptz)`);
}

export async function deleteHiddenConversation(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM hidden_conversations WHERE id = ${hiddenId}::uuid`);
}

/** Books its deletion for `after`; one under way has begun by then. */
export async function setHiddenDeletion(
  tx: Database,
  hiddenId: string,
  deletion: {
    state: "delete_scheduled" | "deleting";
    reason: ConversationDeleteReason;
    /** Null when begun again after a restore, whose record names no one. */
    userId: string | null;
    after: Date;
    /** Whether what its sessions wrote in memory is deleted with it. */
    memory: boolean;
  },
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations SET state = ${deletion.state},
      deletion_released_at = NULL, delete_reason = ${deletion.reason},
      delete_memory = ${deletion.memory},
      delete_by_user_id = ${deletion.userId}::uuid,
      delete_after = ${deletion.after.toISOString()}::timestamptz
    WHERE id = ${hiddenId}::uuid`);
}

export async function clearHiddenDeletion(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
      delete_by_user_id = NULL, delete_after = NULL, delete_memory = NULL
    WHERE id = ${hiddenId}::uuid`);
}

/**
 * Leaves hidden alone those booked for deletion whose id is not in `kept`,
 * marked as let go at `at`. A kept one still due as it was booked, within a
 * day, is put off to a day from then: once, so that a database restarted day
 * after day does not hold it off for good.
 */
export async function releaseHiddenDeletions(
  tx: Database,
  kept: readonly string[],
  at: Date,
): Promise<{ workspaceId: string; ids: string[] }[]> {
  const keeps = sql`id = ANY(${`{${kept.join(",")}}`}::uuid[])`;
  const now = sql`${at.toISOString()}::timestamptz`;
  await tx.execute(sql`
    UPDATE hidden_conversations hc SET delete_after = ${now} + interval '1 day'
    WHERE state = 'delete_scheduled' AND ${keeps}
      AND delete_after > ${now} AND delete_after < ${now} + interval '1 day'
      AND EXISTS (SELECT 1 FROM receipts r
        WHERE r.owner_id = hc.workspace_id::text
          AND r.operation = 'schedule_conversation_deletion'
          AND r.result ->> 'hidden_id' = hc.id::text
          AND (r.result ->> 'delete_after')::timestamptz = hc.delete_after)`);
  return rowsOf(
    await tx.execute(sql`
      WITH released AS (
        UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
          delete_by_user_id = NULL, delete_after = NULL, delete_memory = NULL,
          deletion_released_at = ${now}
        WHERE state = 'delete_scheduled' AND NOT ${keeps}
        RETURNING id, workspace_id)
      SELECT workspace_id::text AS "workspaceId",
        array_agg(id::text ORDER BY id) AS ids
      FROM released GROUP BY workspace_id`),
  );
}

/** Moves the deletion on to `deleting` or `deleted`: there is no way back. */
export async function advanceHiddenDeletion(
  tx: Database,
  hiddenId: string,
  state: "deleting" | "deleted",
  at: Date,
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations SET state = ${state},
      deleted_at = ${state === "deleted" ? at.toISOString() : null}::timestamptz
    WHERE id = ${hiddenId}::uuid`);
}

/** Writes nothing when one waits for the conversation already. */
export async function insertHideRequest(
  db: Database,
  row: Names & {
    id: string;
    workspaceId: string;
    userId: string;
    reason: ConversationHideReason | null;
  },
): Promise<void> {
  await db.execute(sql`
    INSERT INTO conversation_hide_requests (id, workspace_id, session_id,
      topic_id, state, reason, requested_by_user_id, requested_at)
    VALUES (${row.id}::uuid, ${row.workspaceId}::uuid, ${row.sessionId}::uuid,
      ${row.topicId}::uuid, 'waiting', ${row.reason}, ${row.userId}::uuid,
      now())
    ON CONFLICT DO NOTHING`);
}

/** Settles the waiting requests `which` holds, of `r`; answers whose. */
export async function settleHideRequests(
  tx: Database,
  which: SQL,
  state: Exclude<ConversationHideRequestState, "waiting">,
  by: { userId: string | null; at: Date },
): Promise<{ id: string; requestedByUserId: string }[]> {
  return rowsOf(
    await tx.execute(sql`
      UPDATE conversation_hide_requests r SET state = ${state},
        settled_at = ${by.at.toISOString()}::timestamptz,
        settled_by_user_id = ${by.userId}::uuid
      WHERE r.state = 'waiting' AND ${which}
      RETURNING r.id::text AS id,
        r.requested_by_user_id::text AS "requestedByUserId"`),
  );
}
