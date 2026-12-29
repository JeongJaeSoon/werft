import { MEMORY_HARVEST_WHOLE_TURN_PATH } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionCleanupHid } from "./cleaned-sessions.ts";
import {
  channelKindOf,
  uuidIn,
  uuidOrNull,
} from "./conversation-visibility.ts";
import {
  memoryFolderReadBy,
  memoryFolderToldTo,
} from "./memory-folder-readers.ts";
import {
  onceBehindPrivateChannel,
  scopeOnceRead,
  sessionStarter,
  sessionVisibleTo,
} from "./session-shares.ts";

// The tables below are named by hand: the enclosing query may read them too.

/**
 * Whether `session` (a sessions row or alias) may be from when its channel was
 * private: its share says so, or went with its content and nothing says.
 */
export const maybeOncePrivate = (session: SQL): SQL =>
  sql`(coalesce(${scopeOnceRead(session)}, 'private_channel') = 'private_channel')`;

/**
 * The channel `at` (workspace_id, team_id, channel_id) is public now and has
 * no session that may be from when it was private, whose words are still its
 * members'.
 */
const openChannel = (at: SQL): SQL =>
  sql`(${channelKindOf(at)} = 'public_channel' AND NOT EXISTS (
    SELECT 1 FROM conversations oc
    JOIN sessions os ON os.parent_conversation_id = oc.id
    WHERE oc.workspace_id = ${at}.workspace_id AND oc.team_id = ${at}.team_id
      AND oc.channel_id = ${at}.channel_id
      AND ${maybeOncePrivate(sql`os`)}))`;

/**
 * What a thing's text is from, a row for each time it was written: read as `v`,
 * with workspace_id, author_session_id and sources (`TurnSourceSet`).
 */
const revisionsOf = (file: SQL): SQL =>
  sql`(SELECT ${file}.workspace_id, mv.author_session_id, mv.sources
    FROM memory_revisions mv WHERE mv.document_id = ${file}.id)`;

/**
 * `revisionsOf` of a refusal: the session and the turn that left it. That of a
 * whole turn names nothing, so its session is all it is from. A file's whose
 * turn is not there came from what cannot be told.
 */
const refusedIn = (refusal: SQL): SQL =>
  sql`(SELECT ${refusal}.workspace_id, ${refusal}.session_id AS author_session_id,
      CASE WHEN ${refusal}.path = ${MEMORY_HARVEST_WHOLE_TURN_PATH} THEN NULL
        WHEN rt.id IS NULL THEN '{}'::jsonb ELSE rt.sources END AS sources
    FROM (SELECT 1) one LEFT JOIN turns rt
      ON rt.session_id = ${refusal}.session_id AND rt.sequence = ${refusal}.turn_id)`;

/**
 * Of the sessions `v` was written in, with those they were forked from, one
 * for which `test` holds, or `cleaned` for one no list of sessions shows any
 * more. One nothing says the share of could have been read by anyone.
 */
const writtenIn = (test: SQL, cleaned: SQL = test): SQL =>
  sql`EXISTS (WITH RECURSIVE began(id) AS (
      SELECT v.author_session_id WHERE v.author_session_id IS NOT NULL
      UNION
      SELECT fs.forked_from_session_id FROM began
      JOIN sessions fs ON fs.id = began.id
      WHERE fs.forked_from_session_id IS NOT NULL)
    SELECT 1 FROM began LEFT JOIN sessions ON sessions.id = began.id
    WHERE CASE WHEN ${sessionCleanupHid(sql`began.id`)}
      THEN ${scopeOnceRead(sql`sessions`)} IS NULL OR ${cleaned}
      ELSE ${test} END)`;

/** Whether the session read from `sessions` was asked in the person's own DM. */
const askedInDmOf = (userId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM conversations oc
    WHERE oc.id = sessions.parent_conversation_id
      AND oc.kind = 'dm' AND oc.person_user_id = ${userId}::uuid)`;

/**
 * Whether `userId` is told of what is from the session read from `sessions`,
 * whose content is cleaned up: the person whose one-to-one conversation it was
 * asked in, those in its private channel now, or else who started it.
 */
const seenOnceCleaned = (
  userId: string,
  privateChannels: readonly string[],
): SQL =>
  sql`(CASE
    WHEN EXISTS (SELECT 1 FROM conversations oc
      WHERE oc.id = sessions.parent_conversation_id AND oc.kind = 'dm')
    THEN ${askedInDmOf(userId)}
    WHEN ${onceBehindPrivateChannel}
    THEN ${uuidIn(sql`sessions.parent_conversation_id`, privateChannels)}
    ELSE ${sessionStarter} = ${userId}::uuid END)`;

/**
 * The messages `v` came from, each as `at` (its channel) and `said` (the
 * conversation of an input that names no channel). A set of a shape this does
 * not read is one message of nowhere.
 */
const sourcesOf = sql`jsonb_array_elements(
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
        AND si.workspace_id = v.workspace_id
    ) said ON source.key->>'channel_id' IS NULL
    CROSS JOIN LATERAL (SELECT v.workspace_id AS workspace_id,
      coalesce(source.key->>'team_id', said.team_id) AS team_id,
      coalesce(source.key->>'channel_id', said.channel_id) AS channel_id) at`;
const readFrom = (test: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${sourcesOf} WHERE ${test})`;

type Viewer = SessionViewer;

/**
 * Whether `at` is the direct message of the person `userId` with the agent.
 * Slack's id of one says not whose it is: an input it brought in does, or the
 * session of `origins` that was asked in it, by a turn or, those emptied, by
 * the thread it is linked to.
 */
const theirDm = (origins: SQL, userId: string): SQL =>
  sql`(EXISTS (SELECT 1 FROM conversation_inputs di
      JOIN conversation_topics dt ON dt.id = di.topic_id
      JOIN conversations dc ON dc.id = dt.conversation_id
      WHERE di.workspace_id = at.workspace_id AND di.slack_team_id = at.team_id
        AND di.slack_channel_id = at.channel_id
        AND dc.kind = 'dm' AND dc.person_user_id = ${userId}::uuid)
    OR EXISTS (SELECT 1 FROM ${origins} dv
      JOIN sessions ds ON ds.id = dv.author_session_id
      JOIN conversations dc ON dc.id = ds.parent_conversation_id
      WHERE dc.kind = 'dm' AND dc.person_user_id = ${userId}::uuid
        AND (EXISTS (SELECT 1 FROM turns dm WHERE dm.session_id = ds.id
            AND dm.slack_message->>'channel_id' = at.channel_id
            AND dm.slack_message->>'team_id' = at.team_id)
          OR EXISTS (SELECT 1 FROM session_links dl
            JOIN slack_installations di ON di.id = dl.installation_id
            WHERE dl.session_id = ds.id AND dl.channel_id = at.channel_id
              AND di.team_id = at.team_id))))`;

/**
 * Whether all that `origins` are recorded to be from is the person's own
 * one-to-one conversations with the agent, and something of it is.
 */
const originsOwnDm = (origins: SQL, userId: string): SQL =>
  sql`(EXISTS (SELECT 1 FROM ${origins} v WHERE v.author_session_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM ${origins} v
      WHERE coalesce(v.sources->>'overflow', 'false') <> 'false'
        OR ${writtenIn(sql`NOT ${askedInDmOf(userId)}`)}
        OR ${readFrom(
          sql`(CASE WHEN said.kind = 'dm' THEN said.person_user_id = ${userId}::uuid
            WHEN at.channel_id LIKE 'D%' THEN ${theirDm(origins, userId)}
            ELSE false END) IS NOT TRUE`,
        )}))`;

/**
 * Whether `viewer` may now see every session and message that `origins` are
 * recorded to be from. One whose readers cannot be told is seen by nobody.
 */
function originsSeenBy(db: Database, viewer: Viewer, origins: SQL): SQL {
  const userId = uuidOrNull(viewer.userId);
  if (userId === null || viewer.apiKeyId !== null) return sql`false`;
  const inChannel = sql`EXISTS (SELECT 1 FROM conversations pc
    WHERE ${uuidIn(sql`pc.id`, viewer.privateChannels ?? [])}
      AND pc.workspace_id = at.workspace_id AND pc.team_id = at.team_id
      AND pc.channel_id = at.channel_id)`;
  const elsewhere = sql`sessions.workspace_id IS DISTINCT FROM v.workspace_id`;
  const once = seenOnceCleaned(userId, viewer.privateChannels ?? []);
  return sql`NOT EXISTS (SELECT 1 FROM ${origins} v
    WHERE coalesce(v.sources->>'overflow', 'false') <> 'false'
      OR ${writtenIn(
        sql`${elsewhere} OR ${sessionVisibleTo(db, viewer)} IS NOT TRUE`,
        sql`${elsewhere} OR ${once} IS NOT TRUE`,
      )}
      OR ${readFrom(
        sql`(CASE
          WHEN said.kind = 'dm' THEN said.person_user_id = ${userId}::uuid
          WHEN at.channel_id LIKE 'D%' THEN ${theirDm(origins, userId)}
          WHEN at.channel_id IS NOT NULL THEN ${inChannel} OR ${openChannel(sql`at`)}
          ELSE false END) IS NOT TRUE`,
      )})`;
}

/**
 * The folder a file is in; null for none. A file from before the folders is in
 * the one it was put in only as it was then: a release that knows no folders
 * may have written or held a revision of it since, from any session.
 */
export const folderOfFile = (file: SQL) =>
  sql<
    string | null
  >`CASE WHEN ${file}.scope = 'folder' OR NOT EXISTS (SELECT 1 FROM memory_revisions since WHERE since.document_id = ${file}.id AND since.revision > ${file}.sorted_revision) THEN ${file}.folder_id END`;

/**
 * Whether `viewer`, who manages the agent, is told of `file`, a row of
 * memory_documents that is in no folder: by where it is from
 * (`originsSeenBy`). One with no record of that is its managers' to see.
 */
const oldMemoryToldTo = (db: Database, viewer: Viewer, file: SQL): SQL =>
  originsSeenBy(db, viewer, revisionsOf(file));

/**
 * Whether the viewer, who manages the agent, is told of `file`: by the folder
 * it is in, or in none by where it is from. Whatever names or counts the files
 * of an agent's memory asks this.
 */
export const memoryFileToldTo = (
  db: Database,
  viewer: Viewer,
  file: SQL,
): SQL => sql`CASE WHEN ${folderOfFile(file)} IS NULL
    THEN ${oldMemoryToldTo(db, viewer, file)}
    ELSE ${memoryFolderToldTo(db, viewer, sql`${file}.folder_id`)} END`;

/**
 * Whether a person reads `file` while it is in no folder: one who manages the
 * agent by where it is from, anyone else what is from their own one-to-one
 * conversations alone. Whoever does is in every private channel it is from.
 */
export const oldMemoryReadBy = (
  db: Database,
  { viewer, manages }: { viewer: Viewer; manages: boolean },
  file: SQL,
): SQL =>
  manages
    ? oldMemoryToldTo(db, viewer, file)
    : sql`(${oldMemoryOfOwnDm(viewer, file)} AND ${oldMemoryToldTo(db, viewer, file)})`;

/**
 * Whether a person reads, and so may change, `file`: by the folder it is in,
 * one who manages the agent as `memoryFolderToldTo` has it and anyone else
 * their own alone, or in none by `oldMemoryReadBy`.
 */
export const memoryFileReadBy = (
  db: Database,
  reader: { viewer: Viewer; manages: boolean },
  file: SQL,
): SQL => sql`CASE WHEN ${folderOfFile(file)} IS NULL
    THEN ${oldMemoryReadBy(db, reader, file)}
    ELSE ${memoryFolderReadBy(db, reader, sql`${file}.folder_id`)} END`;

/**
 * Whether all of `file`, in no folder, is from the person's own one-to-one
 * conversations: it may then go to their own folder.
 */
export const oldMemoryOfOwnDm = (viewer: Viewer, file: SQL): SQL => {
  const userId = uuidOrNull(viewer.userId);
  return userId === null ? sql`false` : originsOwnDm(revisionsOf(file), userId);
};

/**
 * The same of `refusal`, a row of memory_harvest_refusals: by the folder it was
 * for, or with none by the session and turn that left it, whatever became of a
 * file at its path. One that names no session is told to nobody.
 */
export const memoryRefusalToldTo = (
  db: Database,
  viewer: Viewer,
  refusal: SQL,
): SQL => sql`CASE WHEN ${refusal}.folder_id IS NOT NULL
    THEN ${memoryFolderToldTo(db, viewer, sql`${refusal}.folder_id`)}
    WHEN ${refusal}.session_id IS NULL THEN false
    ELSE ${originsSeenBy(db, viewer, refusedIn(refusal))} END`;

/** The private channels `file` is from, as rows of (team_id, channel_id). */
export const oldMemoryChannels = (file: SQL): SQL =>
  sql`(WITH RECURSIVE began(id) AS (
      SELECT v.author_session_id FROM ${revisionsOf(file)} v
      WHERE v.author_session_id IS NOT NULL
      UNION
      SELECT fs.forked_from_session_id FROM began
      JOIN sessions fs ON fs.id = began.id
      WHERE fs.forked_from_session_id IS NOT NULL)
    SELECT pc.team_id, pc.channel_id FROM began
    JOIN sessions ON sessions.id = began.id
    JOIN conversations pc ON pc.id = sessions.parent_conversation_id
      AND pc.kind = 'channel'
    WHERE ${onceBehindPrivateChannel}
    UNION
    SELECT at.team_id, at.channel_id FROM ${revisionsOf(file)} v
    CROSS JOIN ${sourcesOf}
    WHERE at.channel_id NOT LIKE 'D%' AND ${openChannel(sql`at`)} IS NOT TRUE)`;

/**
 * Whether `file` holds something of a private channel's: moving it would tell
 * others what only those in the channel were told.
 */
export const oldMemoryOfChannel = (file: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${revisionsOf(file)} v
    WHERE ${writtenIn(onceBehindPrivateChannel)}
      OR ${readFrom(
        sql`(at.channel_id NOT LIKE 'D%' AND ${openChannel(sql`at`)} IS NOT TRUE)`,
      )})`;
