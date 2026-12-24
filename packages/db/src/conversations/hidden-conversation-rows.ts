import type {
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
