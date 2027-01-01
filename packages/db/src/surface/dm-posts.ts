import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// Werft's posts in a Slack DM that are in none of its threads. No row says
// which talk such a post is of, so one is told by when it was written, or by
// what its key names.

/** The DM conversations of `topics`, as `d`. */
const dmsOf = (topics: SQL): SQL => sql`(
  SELECT DISTINCT c.id, c.agent_id, c.workspace_id
  FROM conversation_topics tp JOIN conversations c ON c.id = tp.conversation_id
  WHERE tp.id IN (${topics}) AND c.kind = 'dm') d`;

/**
 * The Slack channels of those DMs (agent_id, workspace_id, team_id,
 * channel_id). A talk that was hidden names none, so they are also those of
 * the DM's other topics and of the talk's own messages.
 */
const dmChannelsOf = (topics: SQL): SQL => sql`
  SELECT d.agent_id, d.workspace_id, t.slack_team_id AS team_id,
    t.slack_channel_id AS channel_id
  FROM ${dmsOf(topics)} JOIN conversation_topics t ON t.conversation_id = d.id
  WHERE t.slack_channel_id IS NOT NULL
  UNION SELECT d.agent_id, d.workspace_id, e.team_id, e.channel_id
  FROM ${dmsOf(topics)}
  JOIN conversation_turns ct ON ct.conversation_id = d.id
    AND ct.topic_id IN (${topics})
  JOIN conversation_engagements e ON e.conversation_turn_id = ct.id
  UNION SELECT d.agent_id, d.workspace_id, i.slack_team_id, i.slack_channel_id
  FROM ${dmsOf(topics)} JOIN conversation_topics t ON t.conversation_id = d.id
  JOIN conversation_inputs i ON i.topic_id = t.id
  WHERE t.id IN (${topics}) AND i.slack_channel_id IS NOT NULL`;

/** Whether topic `name` is a DM's talk, going on or over, and no thread. */
const isTalk = (name: "tp" | "other"): SQL => {
  const topic = sql.raw(name);
  return sql`(${topic}.conversation_kind = 'dm'
    AND ${topic}.slack_thread_ts IS NULL AND ${topic}.session_id IS NULL)`;
};

/**
 * Whether post `o` was written while the talk that `hiddenId` hid was the
 * DM's: after the talk before it was over, until it was hidden or, hidden
 * again once it was shown anew, until the next began. One written at the very
 * time a talk ended or began is of both.
 */
const writtenInTalk = (hiddenId: string): SQL => sql`EXISTS (
  SELECT 1 FROM hidden_conversations hc
  JOIN conversation_topics tp ON tp.id = hc.topic_id AND ${isTalk("tp")}
  WHERE hc.id = ${hiddenId}::uuid AND hc.slack_thread_ts IS NULL
    AND o.created_at <= hc.hidden_at
    AND NOT EXISTS (SELECT 1 FROM conversation_topics other
      LEFT JOIN hidden_conversations oh ON oh.topic_id = other.id
      WHERE other.conversation_id = tp.conversation_id AND other.id <> tp.id
        AND ${isTalk("other")}
        AND CASE WHEN other.created_at > tp.created_at
          THEN other.created_at < o.created_at
          ELSE least(oh.hidden_at, tp.created_at) > o.created_at END))`;

/**
 * The turns, and what one of them had Werft put up, which a post's key names:
 * a routine's card, a time to look again, the line for the work it handed on.
 */
const putUpFor = (turns: SQL): SQL => sql`
  SELECT t.id FROM (${turns}) t (id)
  UNION SELECT rc.id FROM routine_cards rc WHERE rc.turn_id IN (${turns})
  UNION SELECT f.id FROM conversation_follow_ups f
    WHERE f.armed_turn_id IN (${turns})
  UNION SELECT l.id FROM handoff_lines l WHERE l.giver_turn_id IN (${turns})`;

/**
 * The ids of the posts of the DM itself that go with a deletion of `topics`,
 * hidden as `hiddenId`, whatever their kind: of a talk every one written in
 * it, and of any the ones of `turns`. None in a channel. A DM may have a great
 * many posts, so what they are held against is worked out once.
 */
export const dmPostsGone = async (
  db: Database,
  { hiddenId, topics, turns }: { hiddenId: string; topics: SQL; turns: SQL },
): Promise<string[]> =>
  rowsOf<{ id: string }>(
    await db.execute(sql`
      WITH at AS MATERIALIZED (${dmChannelsOf(topics)}),
      named AS MATERIALIZED (${putUpFor(turns)}),
      posts AS MATERIALIZED (
        SELECT o.id, o.created_at, o.dedupe_key
        FROM at JOIN slack_installations i ON i.workspace_id = at.workspace_id
          AND i.team_id = at.team_id
        JOIN slack_outbox o ON o.installation_id = i.id
          AND o.agent_id = at.agent_id AND o.channel_id = at.channel_id
        WHERE o.thread_ts = ''
          AND o.body - 'in_talk'::text <> '{"text": ""}'::jsonb)
      SELECT o.id::text AS id FROM posts o
      WHERE ${writtenInTalk(hiddenId)}
        OR o.id IN (SELECT p.id FROM posts p
          CROSS JOIN LATERAL regexp_matches(p.dedupe_key,
            '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', 'g') AS key (ids)
          WHERE key.ids[1]::uuid IN (SELECT named.id FROM named))`),
  ).map(({ id }) => id);
