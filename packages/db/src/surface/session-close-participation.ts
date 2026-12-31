import { sql } from "drizzle-orm";
import {
  endFollowUpsOfClosed,
  sessionLookedBackAt,
  threadTopicInputs,
  threadTopicKeepsUnansweredInput,
} from "../conversations/index.ts";
import type { SessionCloseParticipation } from "../sessions/index.ts";
import { sessionHasOpenWait } from "../waits/index.ts";

/**
 * Slack's part in closing tasks. A task's thread is alive while an input is
 * taken into its topic, or the inbox takes in a post of it that is not a
 * bot's: whatever M1 judges it, and whether or not the inbox handed it on
 * yet (a reply the buffer let go of waits there for its retry). Dropped
 * events and edits or deletes keep no thread. A task's time rules read
 * through its open links only (one closes after its session does); the
 * cleanup reads through its closed ones too, and leaves a session while the
 * topic of any of its threads keeps an input never answered. Handed off means its first
 * primary link, the DM hand-off. The session is the close's `s`, as the
 * part's type names it.
 */
export const slackSessionCloseParticipation: SessionCloseParticipation = {
  workClosed: endFollowUpsOfClosed,
  threadActivityAt(_s, threads) {
    const inputs = threadTopicInputs({
      agentId: sql.raw("l.agent_id"),
      teamId: sql.raw("si.team_id"),
      channelId: sql.raw("l.channel_id"),
      threadTs: sql.raw("l.thread_id"),
    });
    const open = threads === "open" ? sql` AND l.closed_at IS NULL` : sql``;
    return [
      sql`(SELECT max(${inputs.receivedAt}) FROM session_links l
          JOIN slack_installations si ON si.id = l.installation_id
          ${inputs.join}
          WHERE l.session_id = s.id${open})`,
      sql`(SELECT max(e.received_at) FROM session_links l
          JOIN slack_installations si ON si.id = l.installation_id
          JOIN slack_apps sa ON sa.app_id = si.app_id
          JOIN slack_inbound_events e ON e.team_id = si.team_id
            AND e.from_bot IS NOT TRUE
            AND e.conversation_key =
              sa.id::text || ':' || l.channel_id || ':' || l.thread_id
          WHERE l.session_id = s.id${open})`,
    ];
  },
  keepsUnansweredInput(_s) {
    const kept = threadTopicKeepsUnansweredInput({
      agentId: sql.raw("l.agent_id"),
      teamId: sql.raw("si.team_id"),
      channelId: sql.raw("l.channel_id"),
      threadTs: sql.raw("l.thread_id"),
    });
    return sql`EXISTS (SELECT 1 FROM session_links l
      JOIN slack_installations si ON si.id = l.installation_id
      WHERE l.session_id = s.id AND ${kept})`;
  },
  hasOpenWait: sessionHasOpenWait,
  isLookedBackAt: sessionLookedBackAt,
  notHandedOff(_s) {
    return sql`NOT EXISTS (SELECT 1 FROM session_links fl
    WHERE fl.session_id = s.id AND fl.role = 'primary')`;
  },
  handedOffAt(_s) {
    return sql`(SELECT min(fl.created_at) FROM session_links fl
      WHERE fl.session_id = s.id AND fl.role = 'primary')`;
  },
};
