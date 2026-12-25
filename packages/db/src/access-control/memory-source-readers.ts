import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  channelKindOf,
  uuidIn,
  uuidOrNull,
} from "./conversation-visibility.ts";
import { behindPrivateChannel, sessionVisibleTo } from "./session-shares.ts";

// The tables below are named by hand: the enclosing query may read them too.

/**
 * The channel `at` (workspace_id, team_id, channel_id) is public now and has
 * no session from when it was private, whose words are still its members'.
 */
const openChannel = (at: SQL): SQL =>
  sql`(${channelKindOf(at)} = 'public_channel' AND NOT EXISTS (
    SELECT 1 FROM conversations oc
    JOIN sessions os ON os.parent_conversation_id = oc.id
    JOIN session_shares sh ON sh.session_id = os.id AND sh.scope = 'private_channel'
    WHERE oc.workspace_id = ${at}.workspace_id AND oc.team_id = ${at}.team_id
      AND oc.channel_id = ${at}.channel_id))`;

/** The sessions a revision `v` was written in, with those they were forked from. */
const writtenIn = (test: SQL): SQL =>
  sql`EXISTS (WITH RECURSIVE began(id) AS (
      SELECT v.author_session_id WHERE v.author_session_id IS NOT NULL
      UNION
      SELECT fs.forked_from_session_id FROM began
      JOIN sessions fs ON fs.id = began.id
      WHERE fs.forked_from_session_id IS NOT NULL)
    SELECT 1 FROM began LEFT JOIN sessions ON sessions.id = began.id
    WHERE ${test})`;

/**
 * The messages a revision `v` came from, each as `at` (its channel) and
 * `said` (the conversation of an input that names no channel). A set of a
 * shape this does not read is one message of nowhere.
 */
const readFrom = (file: SQL, test: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM jsonb_array_elements(
      CASE WHEN v.sources IS NULL THEN '[]'::jsonb
        WHEN jsonb_typeof(v.sources->'direct') = 'array'
          AND jsonb_typeof(v.sources->'inherited') = 'array'
        THEN (v.sources->'direct') || (v.sources->'inherited')
        ELSE '[{}]'::jsonb END) AS source(key)
    LEFT JOIN LATERAL (
      SELECT sc.kind, sc.person_user_id, sc.team_id, sc.channel_id
      FROM conversation_inputs si
      JOIN conversation_topics st ON st.id = si.topic_id
      JOIN conversations sc ON sc.id = st.conversation_id
      WHERE si.id = (source.key->>'input_id')::uuid
        AND si.workspace_id = ${file}.workspace_id
    ) said ON source.key->>'channel_id' IS NULL
    CROSS JOIN LATERAL (SELECT ${file}.workspace_id AS workspace_id,
      coalesce(source.key->>'team_id', said.team_id) AS team_id,
      coalesce(source.key->>'channel_id', said.channel_id) AS channel_id) at
    WHERE ${test})`;

/**
 * Whether `viewer`, who manages the agent, is told of `file`, a row of
 * memory_documents that is in no folder: every session and message its
 * revisions are recorded to be from must be one they may see now. One whose
 * readers cannot be told keeps the file from everyone; a file with no record
 * of where it is from is its managers' to see.
 */
export function oldMemoryToldTo(
  db: Database,
  viewer: Parameters<typeof sessionVisibleTo>[1],
  file: SQL,
): SQL {
  const userId = uuidOrNull(viewer.userId);
  if (userId === null || viewer.apiKeyId !== null) return sql`false`;
  const inChannel = sql`EXISTS (SELECT 1 FROM conversations pc
    WHERE ${uuidIn(sql`pc.id`, viewer.privateChannels ?? [])}
      AND pc.workspace_id = at.workspace_id AND pc.team_id = at.team_id
      AND pc.channel_id = at.channel_id)`;
  // Slack's id of a direct message says not whose it is: an input it brought
  // in does, or the session of this file that was asked in it.
  const theirDm = sql`(EXISTS (SELECT 1 FROM conversation_inputs di
      JOIN conversation_topics dt ON dt.id = di.topic_id
      JOIN conversations dc ON dc.id = dt.conversation_id
      WHERE di.workspace_id = at.workspace_id AND di.slack_team_id = at.team_id
        AND di.slack_channel_id = at.channel_id
        AND dc.kind = 'dm' AND dc.person_user_id = ${userId}::uuid)
    OR EXISTS (SELECT 1 FROM memory_revisions dv
      JOIN sessions ds ON ds.id = dv.author_session_id
      JOIN conversations dc ON dc.id = ds.parent_conversation_id
      JOIN turns dm ON dm.session_id = ds.id
      WHERE dv.document_id = ${file}.id
        AND dc.kind = 'dm' AND dc.person_user_id = ${userId}::uuid
        AND dm.slack_message->>'channel_id' = at.channel_id
        AND dm.slack_message->>'team_id' = at.team_id))`;
  return sql`NOT EXISTS (SELECT 1 FROM memory_revisions v
    WHERE v.document_id = ${file}.id AND (
      coalesce(v.sources->>'overflow', 'false') <> 'false'
      OR ${writtenIn(sql`sessions.workspace_id IS DISTINCT FROM ${file}.workspace_id
        OR ${sessionVisibleTo(db, viewer)} IS NOT TRUE`)}
      OR ${readFrom(
        file,
        sql`(CASE
          WHEN said.kind = 'dm' THEN said.person_user_id = ${userId}::uuid
          WHEN at.channel_id LIKE 'D%' THEN ${theirDm}
          WHEN at.channel_id IS NOT NULL THEN ${inChannel} OR ${openChannel(sql`at`)}
          ELSE false END) IS NOT TRUE`,
      )}))`;
}

/**
 * Whether `file` holds something of a private channel's: moving it would tell
 * others what only those in the channel were told.
 */
export const oldMemoryOfChannel = (file: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM memory_revisions v
    WHERE v.document_id = ${file}.id AND (
      ${writtenIn(behindPrivateChannel)}
      OR ${readFrom(
        file,
        sql`(at.channel_id NOT LIKE 'D%' AND ${openChannel(sql`at`)} IS NOT TRUE)`,
      )}))`;
