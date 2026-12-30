import { type SQL, sql } from "drizzle-orm";

/**
 * The direct keys `k` of turn `t`, a session's or a topic's, each with the
 * input `i` it names. One a tool read is listed as inherited too
 * (source-sets.ts), and asks for nothing unless it came in as the turn's own
 * input. A row from before the two were told apart says of none that it was
 * read.
 */
export const directKeysOf = (t: SQL) => sql`jsonb_array_elements(
    CASE WHEN jsonb_typeof(${t}.sources->'direct') = 'array'
      THEN ${t}.sources->'direct' ELSE '[]'::jsonb END) k
  CROSS JOIN LATERAL (SELECT coalesce(${t}.sources->'inherited'
    @> jsonb_build_array(k.value), false) AS read) was
  LEFT JOIN conversation_inputs i ON i.id = (k.value->>'input_id')::uuid`;

/** Whether the topic turn `id` names was asked by a message that is deleted. */
export const topicTurnAskedInDeleted = (id: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_turns ct CROSS JOIN LATERAL ${directKeysOf(sql.raw("ct"))}
  JOIN deleted_sources d ON d.workspace_id = ct.workspace_id
    AND (d.team_id, d.channel_id, d.ts) IN (
      (k.value->>'team_id', k.value->>'channel_id', k.value->>'ts'),
      (i.slack_team_id, i.slack_channel_id, i.slack_ts))
  WHERE ct.id = ${id} AND NOT was.read)`;
