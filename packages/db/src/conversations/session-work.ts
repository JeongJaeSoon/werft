import { type SQL, sql } from "drizzle-orm";
import {
  closedUnstarted,
  joinSession,
  type SessionAlias,
  sessionAlias,
  sessionCleanedUp,
  sessionCleanupHid,
  sessionNarrowed,
} from "../sessions/index.ts";
import { sessionHiddenAt } from "./hidden-conversations.ts";

export { sessionWorkClosed } from "@werft-ai/platform";

/**
 * Of the session the latest link of a topic's Slack thread names, `column`
 * as a scalar subquery; null when none names one. The link is read by its
 * install and surface ref, as the receive path finds it, and is one made by
 * `heldAt` when given: the work a reply was held for, not one a later
 * mention opened in the same thread.
 */
const threadWork =
  (column: SQL) =>
  (agentId: SQL, topicId: SQL, heldAt?: SQL): SQL =>
    sql`(
  SELECT ${column} FROM session_links l
  ${joinSession("s", "l.session_id")}
  JOIN conversation_topics tp ON tp.id = ${topicId}
  WHERE l.agent_id = ${agentId}
    AND l.installation_id IN (
      SELECT i.id FROM slack_installations i
      JOIN slack_apps sa ON sa.app_id = i.app_id
      WHERE sa.agent_id = ${agentId} AND i.team_id = tp.slack_team_id)
    AND l.surface_ref = tp.slack_channel_id || ':' || tp.slack_thread_ts
    ${heldAt === undefined ? sql`` : sql`AND (${heldAt} IS NULL OR l.created_at <= ${heldAt})`}
  ORDER BY l.created_at DESC, l.id DESC LIMIT 1)`;

const detachedOf = (session: SQL) => sql`EXISTS (
    SELECT 1 FROM session_links dl
    WHERE dl.session_id = ${session}.id AND dl.revoked_at IS NOT NULL)`;
// Not `sessionAlias`: `sessions/` may still be loading when this module is.
const detached = detachedOf(sql.raw("s"));

/**
 * Whether `session`, asked for in a channel, has left its thread there: a
 * narrower share detaches it for good. What a conversation of the channel
 * reads has none, whoever asks: everyone in the thread reads the answer.
 */
export const leftItsThread = (session: SessionAlias) =>
  sql`(${sessionNarrowed(session)} OR ${detachedOf(session)})`;

/**
 * Whether the session that is the thread's work was hidden or left the thread
 * after `since`, and is so now. One that had left by then, or been hidden, is
 * not what was talked of there since, whatever comes of it later.
 */
export const threadWorkGone = (agentId: SQL, topicId: SQL, since: SQL): SQL => {
  const s = sessionAlias("s");
  const id = sql`${s}.id`;
  return threadWork(sql`((${sessionCleanedUp(id)} OR ${leftItsThread(s)})
    AND NOT EXISTS (
      SELECT 1 FROM session_links ended
      WHERE ended.session_id = ${id} AND ended.revoked_at <= ${since})
    AND NOT ${sessionCleanupHid(id, since)}
    AND coalesce(${sessionHiddenAt(id)} > ${since}, true))`)(agentId, topicId);
};

/**
 * The admission of session row `s` as its Slack thread reads it: work whose
 * thread was detached goes on elsewhere, so to the thread it is closed.
 */
export const workAdmission = sql`(CASE WHEN ${detached}
  THEN 'closed' ELSE s.admission_state END)`;

export const threadWorkAdmission = threadWork(workAdmission);

/**
 * Whether the thread's work is over with nothing of it left to arm again; not
 * so of a task started over before its first turn, which that closed.
 */
export const threadWorkOver = (agentId: SQL, topicId: SQL): SQL =>
  threadWork(sql`(${workAdmission} = 'closed' AND NOT ${closedUnstarted})`)(
    agentId,
    topicId,
  );
export const threadWorkSession = threadWork(sql`l.session_id`);
/** The same, null once its thread was detached. */
export const threadAttachedSession = threadWork(
  sql`CASE WHEN NOT ${detached} THEN s.id END`,
);
export const threadWorkLinkedAt = threadWork(sql`l.created_at`);
