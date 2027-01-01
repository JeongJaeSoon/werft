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
 * When the talk that `hiddenId` hid was the DM's, as (since, until): after the
 * talk before it was over, until it was hidden or, hidden again once it was
 * shown anew, until the next began. A post written at the very time a talk
 * ended or began is of both. No row for a thread.
 */
const timeOfTalk = (hiddenId: string): SQL => sql`
  SELECT (SELECT max(least(tp.created_at, (
        SELECT max(oh.hidden_at) FROM hidden_conversations oh
        WHERE oh.topic_id = other.id)))
      FROM conversation_topics other
      WHERE other.conversation_id = tp.conversation_id AND other.id <> tp.id
        AND ${isTalk("other")} AND other.created_at <= tp.created_at) AS since,
    least(hc.hidden_at, (SELECT min(other.created_at)
      FROM conversation_topics other
      WHERE other.conversation_id = tp.conversation_id
        AND ${isTalk("other")} AND other.created_at > tp.created_at)) AS until
  FROM hidden_conversations hc
  JOIN conversation_topics tp ON tp.id = hc.topic_id AND ${isTalk("tp")}
  WHERE hc.id = ${hiddenId}::uuid AND hc.slack_thread_ts IS NULL`;

/**
 * The turns, and what one of them had Werft put up, which a post's key names:
 * a routine's card, a time to look again, the line for the work it handed on.
 */
async function putUpFor(db: Database, turns: SQL): Promise<Set<string>> {
  const idsOf = async (query: SQL) =>
    rowsOf<{ id: string }>(await db.execute(query)).map(({ id }) => id);
  const of = await idsOf(sql`SELECT t.id::text AS id FROM (${turns}) t (id)`);
  if (of.length === 0) return new Set();
  const these = sql`${`{${of.join(",")}}`}::uuid[]`;
  return new Set([
    ...of,
    ...(await idsOf(sql`
      SELECT id::text AS id FROM routine_cards WHERE turn_id = ANY(${these})
      UNION ALL SELECT id::text FROM conversation_follow_ups
        WHERE armed_turn_id = ANY(${these})
      UNION ALL SELECT id::text FROM handoff_lines
        WHERE giver_turn_id = ANY(${these})`)),
  ]);
}

const IDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

/**
 * The ids of the posts of the DM itself that go with a deletion of `topics`,
 * hidden as `hiddenId`, whatever their kind: of a talk every one written in
 * it, and of any the ones of `turns`. None in a channel. A DM may have a great
 * many posts and turns, so their ids are matched here: no plan of a join can
 * then read all of the one for each of the other.
 */
export async function dmPostsGone(
  db: Database,
  { hiddenId, topics, turns }: { hiddenId: string; topics: SQL; turns: SQL },
): Promise<string[]> {
  const posts = rowsOf<{ id: string; key: string | null }>(
    await db.execute(sql`
      WITH at AS MATERIALIZED (${dmChannelsOf(topics)}),
      talk AS MATERIALIZED (${timeOfTalk(hiddenId)})
      SELECT o.id::text AS id, CASE WHEN NOT EXISTS (
        SELECT 1 FROM talk WHERE o.created_at <= talk.until
          AND (talk.since IS NULL OR o.created_at >= talk.since))
        THEN o.dedupe_key END AS key
      FROM at JOIN slack_installations i ON i.workspace_id = at.workspace_id
        AND i.team_id = at.team_id
      JOIN slack_outbox o ON o.installation_id = i.id
        AND o.agent_id = at.agent_id AND o.channel_id = at.channel_id
      WHERE o.thread_ts = ''
        AND o.body - 'in_talk'::text <> '{"text": ""}'::jsonb`),
  );
  if (posts.every(({ key }) => key === null)) return posts.map(({ id }) => id);
  const named = await putUpFor(db, turns);
  return posts.flatMap(({ id, key }) =>
    key === null || key.match(IDS)?.some((each) => named.has(each)) ? id : [],
  );
}
