import type {
  ConversationDeleteReason,
  HiddenConversationReason,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

// Every write of `hidden_conversations`, which says of a conversation, or of
// one session alone, that it is hidden, to be deleted, being deleted or
// deleted. The caller holds its place, and each write names the states it
// moves it from: one that another act moved meanwhile is left as that left it.

/**
 * Whether something written in the topic stands in Slack: a message taken
 * from there or posted there from the web. Nothing once it is deleted.
 */
export const topicInSlack = (topicId: SQL): SQL =>
  sql`(EXISTS (SELECT 1 FROM conversation_inputs si
      WHERE si.topic_id = ${topicId} AND si.slack_ts IS NOT NULL)
    OR EXISTS (SELECT 1 FROM conversation_turns st
      JOIN conversation_engagements se ON se.conversation_turn_id = st.id
      WHERE st.topic_id = ${topicId}))`;

/** Whether what was said in the hiding `hc` stands in Slack. */
export const hiddenInSlack = sql`coalesce(hc.in_slack,
  hc.slack_thread_ts IS NOT NULL OR ${topicInSlack(sql`hc.topic_id`)})`;

export async function insertHiddenConversation(
  tx: Database,
  row: {
    id: string;
    workspaceId: string;
    /** What it names: the session, the topic or the Slack thread. */
    sessionId: string | null;
    topicId: string | null;
    thread: { teamId: string; channelId: string; threadTs: string } | null;
    reason: HiddenConversationReason;
    userId: string | null;
    saw: boolean;
    at: Date;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO hidden_conversations (id, workspace_id, session_id, topic_id,
      slack_team_id, slack_channel_id, slack_thread_ts, in_slack, state, reason,
      hidden_by_user_id, hider_saw, hidden_at)
    VALUES (${row.id}::uuid, ${row.workspaceId}::uuid, ${row.sessionId}::uuid,
      ${row.topicId}::uuid, ${row.thread?.teamId ?? null},
      ${row.thread?.channelId ?? null}, ${row.thread?.threadTs ?? null},
      ${row.thread !== null} OR ${topicInSlack(sql`${row.topicId}::uuid`)},
      'hidden', ${row.reason}, ${row.userId}::uuid, ${row.saw},
      ${row.at.toISOString()}::timestamptz)`);
}

export async function deleteHiddenConversation(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM hidden_conversations
    WHERE id = ${hiddenId}::uuid AND state IN ('hidden', 'delete_scheduled')`);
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
    /** Whether it was out of sight by nothing else, for one booked. */
    hid?: boolean;
  },
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations SET state = ${deletion.state},
      deletion_released_at = NULL, delete_reason = ${deletion.reason},
      delete_by_user_id = ${deletion.userId}::uuid,
      delete_after = ${deletion.after.toISOString()}::timestamptz,
      deletion_hid = ${deletion.hid ?? null}
    WHERE id = ${hiddenId}::uuid AND state <> 'deleted'
      ${deletion.state === "delete_scheduled" ? sql`AND state = 'hidden'` : sql``}`);
}

/**
 * Whether calling off the booked deletion of `hc` shows it again. Of one that
 * an earlier release booked its receipt tells, the last of its bookings, when
 * that is of the very time it was hidden at; without one it is taken to have
 * been hidden before.
 */
export const hiddenByBooking = sql`(hc.state = 'delete_scheduled'
  AND coalesce(hc.deletion_hid, EXISTS (SELECT 1 FROM receipts r
    WHERE r.owner_id = hc.workspace_id::text
      AND r.created_at BETWEEN hc.hidden_at - interval '1 hour'
        AND hc.hidden_at + interval '1 hour'
      AND r.operation = 'schedule_conversation_deletion'
      AND r.result ->> 'hidden_id' = hc.id::text
      AND (r.result ->> 'scheduled_at')::timestamptz = hc.hidden_at
      AND NOT EXISTS (SELECT 1 FROM receipts later
        WHERE later.owner_id = r.owner_id AND later.created_at >= r.created_at
          AND later.operation = r.operation
          AND later.result ->> 'hidden_id' = hc.id::text
          AND (later.result ->> 'scheduled_at')::timestamptz > hc.hidden_at))))`;

/**
 * Leaves it hidden alone.
 * What its booking hid is forgotten by the database as it does, so that the
 * next booking is not told by this one (hidden_conversations_end_booking).
 */
export async function clearHiddenDeletion(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
      delete_by_user_id = NULL, delete_after = NULL,
      deletion_released_at = NULL
    WHERE id = ${hiddenId}::uuid AND state = 'delete_scheduled'`);
}

/** Something else hides it from here on, whatever its booked deletion did. */
export async function keepHiddenApart(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations SET deletion_hid = false
    WHERE id = ${hiddenId}::uuid AND state = 'delete_scheduled'`);
}

/** Counts the days of the booked deletion anew, to end at `after`. */
export async function restartHiddenDeletion(
  tx: Database,
  hiddenId: string,
  after: Date,
): Promise<void> {
  await tx.execute(sql`
    UPDATE hidden_conversations
    SET delete_after = ${after.toISOString()}::timestamptz
    WHERE id = ${hiddenId}::uuid AND state = 'delete_scheduled'`);
}

/**
 * Puts off to a day from `at` those of the booked deletions that are still due
 * as they were booked, within a day: once, so that a database restarted day
 * after day does not hold them off for good.
 */
export async function putOffHiddenDeletions(
  tx: Database,
  ids: readonly string[],
  at: Date,
): Promise<void> {
  const now = sql`${at.toISOString()}::timestamptz`;
  await tx.execute(sql`
    UPDATE hidden_conversations hc SET delete_after = ${now} + interval '1 day'
    WHERE state = 'delete_scheduled'
      AND id = ANY(${`{${ids.join(",")}}`}::uuid[])
      AND delete_after > ${now} AND delete_after < ${now} + interval '1 day'
      AND EXISTS (SELECT 1 FROM receipts r
        WHERE r.owner_id = hc.workspace_id::text
          AND r.operation = 'schedule_conversation_deletion'
          AND r.result ->> 'hidden_id' = hc.id::text
          AND (r.result ->> 'delete_after')::timestamptz = hc.delete_after)`);
}

/** Moves the deletion on to `deleting` or `deleted`: there is no way back. */
export async function advanceHiddenDeletion(
  tx: Database,
  hiddenId: string,
  state: "deleting" | "deleted",
  at: Date,
): Promise<void> {
  const deletedAt =
    state === "deleted" ? sql`${at.toISOString()}::timestamptz` : sql`NULL`;
  await tx.execute(sql`
    UPDATE hidden_conversations SET state = ${state},
      deleted_at = ${deletedAt}, cleared_at = ${deletedAt}
    WHERE id = ${hiddenId}::uuid
      AND state = ${state === "deleted" ? "deleting" : "delete_scheduled"}`);
}

/** `hc` is deleted, and not marked as gone over to its end. */
export const deletedBefore = sql`(hc.state = 'deleted'
  AND hc.only_session_id IS NULL AND hc.cleared_at IS NULL)`;

/** One of them is gone over to its end. */
export const markCleared = (tx: Database, hiddenId: string): Promise<unknown> =>
  tx.execute(sql`
    UPDATE hidden_conversations hc SET cleared_at = now()
    WHERE hc.id = ${hiddenId}::uuid AND ${deletedBefore}`);

const idsOf = (sessionIds: readonly string[]) =>
  sql`ANY(${`{${sessionIds.join(",")}}`}::uuid[])`;

// The sessions `which` picks of those whose deletion is booked for being
// unused, `c`, and that no person hid: each has a row of its own alone.
const bookUnused = (tx: Database, which: SQL) =>
  tx.execute(sql`
    INSERT INTO hidden_conversations (id, workspace_id, only_session_id, state,
      reason, hider_saw, hidden_at, deletion_hid)
    SELECT gen_random_uuid(), s.workspace_id, s.id, 'delete_scheduled',
      'other', false, c.deleted_at, true
    FROM session_cleanups c JOIN sessions s ON s.id = c.session_id
    WHERE c.state = 'deleted' AND s.workspace_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM hidden_sessions h
        WHERE h.session_id = c.session_id) AND ${which}
    ON CONFLICT DO NOTHING`);

export const insertUnusedDeletion = (
  tx: Database,
  sessionId: string,
): Promise<unknown> => bookUnused(tx, sql`c.session_id = ${sessionId}::uuid`);

/**
 * The sessions are in use again, or hidden by a person from here on; one whose
 * days are over is booked still, and keeps its row.
 */
export async function dropUnusedDeletions(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  await tx.execute(sql`
    DELETE FROM hidden_conversations
    WHERE only_session_id = ${idsOf(sessionIds)}
      AND state = 'delete_scheduled'
      AND NOT EXISTS (SELECT 1 FROM session_cleanups c
        WHERE c.session_id = only_session_id AND c.state = 'deleted')`);
}

/** Moves the deletion of a session alone on, as its purge goes. */
export const advanceUnusedDeletion = (
  tx: Database,
  sessionId: string,
  state: "deleting" | "deleted",
): Promise<unknown> =>
  tx.execute(
    state === "deleting"
      ? sql`UPDATE hidden_conversations SET state = 'deleting'
          WHERE only_session_id = ${sessionId}::uuid
            AND state = 'delete_scheduled'`
      : sql`UPDATE hidden_conversations
          SET state = 'deleted', deleted_at = now(), cleared_at = now()
          WHERE only_session_id = ${sessionId}::uuid AND state = 'deleting'`,
  );

/**
 * Makes the rows of sessions alone say what their cleanup says, where a release
 * before this one has run since and moved that alone: booked ones have theirs,
 * ones brought back none, and purged ones are deleted.
 */
export async function matchUnusedDeletions(tx: Database): Promise<void> {
  await bookUnused(tx, sql`true`);
  await tx.execute(sql`
    DELETE FROM hidden_conversations hc
    WHERE hc.only_session_id IS NOT NULL AND hc.state = 'delete_scheduled'
      AND NOT EXISTS (SELECT 1 FROM session_cleanups c
        WHERE c.session_id = hc.only_session_id
          AND c.state IN ('deleted', 'purging', 'purged'))`);
  await tx.execute(sql`
    UPDATE hidden_conversations hc
    SET state = 'deleted', deleted_at = c.purged_at
    FROM session_cleanups c
    WHERE c.session_id = hc.only_session_id AND c.state = 'purged'
      AND hc.state IN ('delete_scheduled', 'deleting')`);
}
