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
 *
 * What the caller names is read in `named`, a subquery of its own, where no
 * alias of this one is in scope: a caller may call its tables anything. What
 * else `column` takes of the caller's goes in as `since`, for `named.since`.
 */
const threadWork =
  (column: SQL, since?: SQL) =>
  (agentId: SQL, topicId: SQL, heldAt?: SQL): SQL =>
    sql`(
  SELECT ${column} FROM (
    SELECT (${agentId})::uuid AS agent_id, (${topicId})::uuid AS topic_id
      ${heldAt === undefined ? sql`` : sql`, (${heldAt})::timestamptz AS held_at`}
      ${since === undefined ? sql`` : sql`, (${since})::timestamptz AS since`}) named
  JOIN conversation_topics tp ON tp.id = named.topic_id
  JOIN session_links l ON l.agent_id = named.agent_id
    AND l.surface_ref = tp.slack_channel_id || ':' || tp.slack_thread_ts
  ${joinSession("s", "l.session_id")}
  WHERE l.installation_id IN (
      SELECT i.id FROM slack_installations i
      JOIN slack_apps sa ON sa.app_id = i.app_id
      WHERE sa.agent_id = named.agent_id AND i.team_id = tp.slack_team_id)
    ${heldAt === undefined ? sql`` : sql`AND (named.held_at IS NULL OR l.created_at <= named.held_at)`}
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
  const from = sql`named.since`;
  return threadWork(
    sql`((${sessionCleanedUp(id)} OR ${leftItsThread(s)})
    AND NOT EXISTS (
      SELECT 1 FROM session_links ended
      WHERE ended.session_id = ${id} AND ended.revoked_at <= ${from})
    AND NOT ${sessionCleanupHid(id, from)}
    AND coalesce(${sessionHiddenAt(id)} > ${from}, true))`,
    since,
  )(agentId, topicId);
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
/**
 * The session the thread's reminders are the business of: null once the
 * thread's work was hidden or left it, whenever that was. Such a session holds
 * none of them, ends none and is told of none.
 */
export const threadWorkHere = (agentId: SQL, topicId: SQL): SQL => {
  const s = sessionAlias("s");
  return threadWork(sql`CASE WHEN NOT (${sessionCleanedUp(sql`${s}.id`)}
    OR ${leftItsThread(s)}) THEN ${s}.id END`)(agentId, topicId);
};
export const threadWorkSession = threadWork(sql`l.session_id`);
/** The same, null once its thread was detached. */
export const threadAttachedSession = threadWork(
  sql`CASE WHEN NOT ${detached} THEN s.id END`,
);
export const threadWorkLinkedAt = threadWork(sql`l.created_at`);
