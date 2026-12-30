import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { ofSessionThread } from "./follow-up-wake.ts";
import {
  createPostgresFollowUpStore,
  lockFollowUpThread,
} from "./follow-ups.ts";

// A thread has one time to be looked at again, set in its conversation or by
// the session that is its work: what the session asks of the conversation's.

/**
 * Has the sets and cancels in the session's thread wait for this transaction.
 * Before the session's own lock: a set in the conversation takes them so.
 */
export async function lockFollowUpsOfSession(
  tx: Database,
  sessionId: string,
): Promise<void> {
  const threads = rowsOf<{ topic_id: string }>(
    await tx.execute(sql`
      SELECT own.id::text AS topic_id FROM session_links sl
      JOIN conversation_topics own ON own.agent_id = sl.agent_id
        AND own.slack_channel_id = sl.channel_id
        AND own.slack_thread_ts = sl.thread_id
      WHERE sl.session_id = ${sessionId}::uuid ORDER BY own.id`),
  );
  for (const { topic_id } of threads) {
    await tx.execute(lockFollowUpThread(topic_id));
  }
}

/**
 * Whether the thread's conversation already set a follow-up for the very
 * message the session's turn is from. One a person turned off counts, or the
 * session would bring back what they stopped; one the agent took back does not.
 */
export async function followUpSetForTurn(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<boolean> {
  const [set] = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM conversation_follow_ups f
      JOIN turns t ON t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence}
        AND t.slack_message ->> 'ts' = f.source_ts
      WHERE ${ofSessionThread("f", turn.sessionId)}
        AND f.state <> 'replaced'
        AND f.end_reason IS DISTINCT FROM 'cancelled_by_agent'
      LIMIT 1`),
  );
  return set !== undefined;
}

/**
 * Ends the open follow-up `userId` asked for in the session's thread, as the
 * agent; when it was for, null for none.
 */
export async function cancelFollowUpOfSession(
  tx: Database,
  input: { workspaceId: string; sessionId: string; userId: string },
): Promise<Date | null> {
  const [open] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT f.id::text AS id FROM conversation_follow_ups f
      WHERE f.workspace_id = ${input.workspaceId}::uuid
        AND f.state IN ('pending', 'held')
        AND f.asked_by_kind = 'user' AND f.asked_by_id = ${input.userId}
        AND ${ofSessionThread("f", input.sessionId)}`),
  );
  if (open === undefined) return null;
  const cancelled = await createPostgresFollowUpStore(tx).cancelAtomic({
    workspaceId: input.workspaceId,
    target: { id: open.id },
    by: { kind: "agent" },
  });
  return cancelled && new Date(cancelled.followUp.dueAt);
}
