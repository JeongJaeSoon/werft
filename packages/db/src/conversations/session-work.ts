import { type SQL, sql } from "drizzle-orm";
import { joinSession } from "../sessions/index.ts";

export {
  CLOSED_WORK_ADMISSION_STATES,
  sessionWorkClosed,
} from "@werft-ai/platform";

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

/** The admission_state of the thread's work (`threadWork`). */
export const threadWorkAdmission = threadWork(sql`s.admission_state`);

/** The session id of the thread's work (`threadWork`). */
export const threadWorkSession = threadWork(sql`l.session_id`);

/** When the thread's work was linked to it (`threadWork`). */
export const threadWorkLinkedAt = threadWork(sql`l.created_at`);
