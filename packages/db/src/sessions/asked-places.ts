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

const askedInDeleted = (workspaceId: SQL) => sql`EXISTS (
  SELECT 1 FROM deleted_sources d WHERE d.workspace_id = ${workspaceId}
    AND (d.team_id, d.channel_id, d.ts) IN (
      (k.value->>'team_id', k.value->>'channel_id', k.value->>'ts'),
      (i.slack_team_id, i.slack_channel_id, i.slack_ts)))`;

/** Whether the topic turn `id` names was asked by a message that is deleted. */
export const topicTurnAskedInDeleted = (id: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_turns ct CROSS JOIN LATERAL ${directKeysOf(sql.raw("ct"))}
  WHERE ct.id = ${id} AND NOT was.read
    AND ${askedInDeleted(sql`ct.workspace_id`)})`;

/**
 * Whether a turn of the session was. Its `source_deleted_at` says so once it
 * was stopped for it, which a deletion told of before the message's own place
 * is not.
 */
export const sessionAskedInDeleted = (sessionId: string) => sql`EXISTS (
  SELECT 1 FROM sessions s JOIN turns t ON t.session_id = s.id
    CROSS JOIN LATERAL ${directKeysOf(sql.raw("t"))}
  WHERE s.id = ${sessionId}::uuid AND NOT was.read
    AND ${askedInDeleted(sql`s.workspace_id`)})`;
