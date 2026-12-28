import { CONVERSATION_READ_LIST_LIMIT } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import {
  andOfGiver,
  channelKindOf,
  codeChannelOpenTo,
  inPublicChannel,
  openedToLiveTeam,
  openToWorkspace,
  shareScope,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  sessionHiddenAt,
  TURN_LISTED,
  topicHidden,
  topicHiddenAt,
  wasRead,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  conversations,
  conversationTopics,
  conversationTurns,
  sessions,
} from "../schema.ts";
import {
  sessionAlias,
  sessionCleanedUp,
  sessionCleanupHid,
  sessionNarrowed,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

/** Where words were said: a session, or a turn of a conversation outside any. */
export type WordsPlace = {
  readonly kind: "session" | "turn";
  readonly id: string;
};

// What `sessionVisibleTo` comes to for every admin of the workspace, whoever
// they are and whichever channels they are in: the one scope that names nobody,
// asked for in a public channel, or in none and left to a team that is still
// there. A scope or a channel kind not known here is closed.
const sessionOpen: SQL = sql`(${shareScope} = 'workspace'
  AND (${inPublicChannel} OR (${sessions}.parent_conversation_id IS NULL
    AND (${openToWorkspace()} OR ${openedToLiveTeam})))
  AND ${codeChannelOpenTo(sql`${sessions}.id`, [])}
  AND NOT ${sessionCleanedUp(sql`sessions.id`)})`;

/**
 * Whether a row of `of` names a Slack channel that is not known to be public
 * now. A search finds posts of public channels alone, in some no binding
 * knows: one it `searched` is closed once a binding says so.
 */
const closedChannelIn = (of: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM (${of}) ch
  WHERE CASE WHEN ch.searched THEN ${channelKindOf(sql`ch`)} = 'private_channel'
    ELSE ${channelKindOf(sql`ch`)} IS DISTINCT FROM 'public_channel' END)`;

/** The ids of the channels a search found posts in, of a `found_by_search`. */
const searchedIn = (found: SQL): SQL => sql`(
  SELECT hit ->> 'id' FROM jsonb_array_elements(${found} -> 'search') hit)`;

/**
 * Whether the session `s` was itself given what not every admin may open: the
 * posts of a channel, or a folder of memory. What nothing tells of counts.
 */
const sessionGivenClosed = sql`(
  (s.closed_to_guests AND s.told_channel_ids IS NULL)
  OR ${closedChannelIn(sql`
    SELECT s.workspace_id, sc.team_id, told.id AS channel_id,
      told.id IN ${searchedIn(sql`s.found_by_search`)} IS TRUE AS searched
    FROM (SELECT unnest(s.told_channel_ids) AS id
      UNION SELECT hits.id FROM ${searchedIn(sql`s.found_by_search`)} hits(id)
    ) told
    LEFT JOIN conversations sc ON sc.id = s.parent_conversation_id`)}
  OR EXISTS (SELECT 1 FROM turns e
    WHERE e.session_id = s.id AND e.started_at IS NOT NULL
      AND e.memory_access IS DISTINCT FROM 'off'
      AND (e.memory_folder_ids IS NULL
        OR EXISTS (SELECT 1 FROM unnest(e.memory_folder_ids) AS given(id)
          WHERE NOT EXISTS (SELECT 1 FROM memory_folders mf
            WHERE mf.id = given.id AND mf.kind IN ('everyone', 'team'))))))`;

/** The ids of those of the sessions `ids` whose words may leave. */
const sessionsOpen = (ids: SQL): SQL => sql`(
  SELECT ${sessions}.id FROM ${sessions} JOIN sessions s ON s.id = ${sessions}.id
  WHERE ${sessions}.id IN (${ids}) AND ${andOfGiver(sessionOpen, sessionOpen)}
    AND NOT ${sessionGivenClosed})`;

// A conversation's turn, as the rows below read it. It read nothing after its
// end; a list read just as a share changed may be of before it.
const OVER = sql`coalesce(t.ended_at, now())`;
const BEGAN = sql`(t.created_at - interval '1 minute')`;

const called = (tools: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM conversation_turn_permits permit
  WHERE permit.turn_id = t.id AND permit.read_tools && ARRAY[${tools}])`;

const readsTasks = called(sql`'list_open_tasks', 'read_task_progress'`);

/**
 * Whether the conversation's turn `t` was itself given what not every admin
 * may open. Which folders of memory it was handed is not kept, so its
 * channel's having one counts. A turn with no permit called no model.
 */
const turnGivenClosed = sql`(
  EXISTS (SELECT 1 FROM conversation_turn_permits permit
    WHERE permit.turn_id = t.id AND permit.read_tools IS NULL)
  OR ${closedChannelIn(sql`
    SELECT t.workspace_id, cr.team_id, cr.channel_id,
      cr.method = 'search' AS searched
    FROM conversation_turn_channel_reads cr
    WHERE cr.turn_id = t.id AND ${wasRead(sql`cr.refused`)}
    UNION ALL
    SELECT t.workspace_id, fc.team_id, hits.id, true
    FROM ${searchedIn(sql`t.found_by_search`)} hits(id)
    JOIN conversations fc ON fc.id = t.conversation_id`)}
  OR EXISTS (SELECT 1 FROM conversations mc
    JOIN memory_folders mf ON mf.agent_id = mc.agent_id
      AND mf.slack_team_id = mc.team_id AND mf.channel_id = mc.channel_id
    WHERE mc.id = t.conversation_id AND mf.created_at <= ${OVER}))`;

/**
 * The turns the turn `t` was shown by `read_turns`, as rows of `id`, and
 * whether each was `hidden` since: those not older than as many as it is
 * shown that are listed still.
 */
const turnsShown = sql`(
  SELECT p.id, p.hidden_at IS NOT NULL AS hidden FROM (
    SELECT pt.id, ${topicHiddenAt(sql`pt.topic_id`)} AS hidden_at
    FROM (SELECT coalesce((SELECT ct.ended_at
        FROM (SELECT ct.* FROM conversation_turns ct
          WHERE ct.conversation_id = t.conversation_id AND ct.id <> t.id
            AND ct.ended_at <= ${OVER}
          ORDER BY ct.ended_at DESC OFFSET 0) ct
        WHERE ${TURN_LISTED} ORDER BY ct.ended_at DESC
        OFFSET ${CONVERSATION_READ_LIST_LIMIT - 1} LIMIT 1), '-infinity')
      AS at OFFSET 0) oldest
    JOIN conversation_turns pt ON pt.conversation_id = t.conversation_id
      AND pt.id <> t.id AND pt.ended_at BETWEEN oldest.at AND ${OVER}
    OFFSET 0) p
  WHERE p.hidden_at IS NULL OR p.hidden_at > ${BEGAN})`;

/** The sessions in the channels and the threads of the turns in `listed`. */
const tasksNear = sql`
  SELECT cs.parent_conversation_id AS conversation_id, NULL::uuid AS topic_id,
    cs.id
  FROM sessions cs
  WHERE cs.parent_conversation_id IN (SELECT conversation_id FROM listed)
  UNION ALL
  SELECT NULL, lt.id, l.session_id FROM conversation_topics lt
  JOIN slack_installations i ON i.workspace_id = lt.workspace_id
    AND i.team_id = lt.slack_team_id
  JOIN session_links l ON l.installation_id = i.id
    AND l.agent_id = lt.agent_id AND l.session_id IS NOT NULL
    AND l.surface_ref = lt.slack_channel_id || ':' || lt.slack_thread_ts
  WHERE lt.id IN (SELECT topic_id FROM listed)`;

/**
 * Those of `tasks_near` that not every admin may open, with when each was
 * hidden or left its channel: a turn begun after was not shown it.
 */
const closedTasks = sql`
  SELECT near.conversation_id, near.topic_id, s.created_at, least(
    (SELECT cu.deleted_at FROM session_cleanups cu
      WHERE cu.session_id = s.id AND ${sessionCleanupHid(sql`s.id`)}),
    ${sessionHiddenAt(sql`s.id`)},
    CASE WHEN ${sessionNarrowed(sessionAlias("s"))} THEN
      (SELECT sh.updated_at FROM session_shares sh
        WHERE sh.session_id = s.id) END) AS gone_at
  FROM tasks_near near JOIN sessions s ON s.id = near.id
  WHERE near.id NOT IN ${sessionsOpen(sql`SELECT id FROM tasks_near`)}`;

/** Whether the turn `t` may have been shown one of `closed_tasks`. */
const readClosedTask = sql`(
  ${readsTasks}
  AND EXISTS (SELECT 1 FROM closed_tasks k
    WHERE (k.conversation_id = t.conversation_id OR k.topic_id = t.topic_id)
      AND k.created_at <= ${OVER}
      AND (k.gone_at IS NULL OR k.gone_at > ${BEGAN})))`;

/**
 * What the place `r` goes on from, whose words it holds, as rows of `kind` and
 * `id`. For a conversation's turn: its topic's turns before it, and the work
 * they handed on, whose answers they were told. For a session: the one it was
 * forked from, the turns that gave it work, and both ways, work handed on.
 */
const goesOnFrom = sql`(
  SELECT 'turn' AS kind, p.id FROM conversation_turns t
  JOIN conversation_turns p ON p.topic_id = t.topic_id
  WHERE r.kind = 'turn' AND t.id = r.id AND p.created_at <= ${OVER}
  UNION ALL
  SELECT 'session', h.receiver_session_id FROM conversation_turns t
  JOIN agent_handoffs h ON h.giver_topic_id = t.topic_id
  WHERE r.kind = 'turn' AND t.id = r.id AND h.receiver_session_id IS NOT NULL
    AND h.created_at <= ${OVER}
  UNION ALL
  SELECT 'session', s.forked_from_session_id FROM sessions s
  WHERE r.kind = 'session' AND s.id = r.id
    AND s.forked_from_session_id IS NOT NULL
  UNION ALL
  SELECT 'turn', p.id FROM sessions s
  JOIN conversation_turns p ON p.conversation_id = s.parent_conversation_id
  WHERE r.kind = 'session' AND s.id = r.id AND (p.routed_session_id = s.id
    OR p.id IN (SELECT o.turn_id FROM conversation_turn_sessions o
      WHERE o.session_id = r.id)
    OR p.id IN (SELECT tp.turn_id FROM task_proposals tp
      WHERE tp.started_session_id = r.id))
  UNION ALL
  SELECT 'session', h.receiver_session_id FROM agent_handoffs h
  WHERE r.kind = 'session' AND h.giver_session_id = r.id
    AND h.receiver_session_id IS NOT NULL
  UNION ALL
  SELECT CASE WHEN h.giver_turn_id IS NULL THEN 'session' ELSE 'turn' END,
    coalesce(h.giver_turn_id, h.giver_session_id) FROM agent_handoffs h
  WHERE r.kind = 'session' AND h.receiver_session_id = r.id)`;

/**
 * The ids of those of `places` whose words may be handed to a tool outside
 * Werft as they stand now: those every workspace admin may open in Werft, and
 * that were given, or read, or go on from, nothing any of them may not. Where
 * that is not known, they are not.
 */
export async function wordsOpenIn(
  db: Database,
  places: readonly WordsPlace[],
): Promise<ReadonlySet<string>> {
  const asked = places.filter(({ id }) => UUID.test(id));
  if (asked.length === 0) return new Set();
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      WITH RECURSIVE asked(kind, id) AS (VALUES ${sql.join(
        asked.map(({ kind, id }) => sql`(${kind}::text, ${id}::uuid)`),
        sql`, `,
      )}), held(place, kind, id) AS (
        SELECT id, kind, id FROM asked
        UNION
        SELECT r.place, before.kind, before.id
        FROM held r CROSS JOIN LATERAL ${goesOnFrom} before
      ), shown(turn_id, id, hidden) AS MATERIALIZED (
        SELECT t.id, more.id, more.hidden FROM (
          SELECT DISTINCT id FROM held WHERE kind = 'turn') one
        JOIN conversation_turns t ON t.id = one.id
        CROSS JOIN LATERAL ${turnsShown} more
        WHERE ${called(sql`'read_turns'`)}
      ), judged AS MATERIALIZED (
        SELECT id FROM held WHERE kind = 'turn' UNION SELECT id FROM shown
      ), listed AS MATERIALIZED (
        SELECT t.conversation_id, t.topic_id FROM judged
        JOIN conversation_turns t ON t.id = judged.id
        WHERE ${readsTasks}
      ), tasks_near AS MATERIALIZED (${tasksNear}
      ), closed_tasks AS MATERIALIZED (${closedTasks}
      ), read_closed AS MATERIALIZED (
        SELECT t.id FROM judged JOIN conversation_turns t ON t.id = judged.id
        WHERE ${turnGivenClosed} OR ${readClosedTask}
      ), closed AS (
        SELECT id FROM held WHERE kind = 'session'
          AND id NOT IN ${sessionsOpen(sql`
            SELECT id FROM held WHERE kind = 'session'`)}
        UNION ALL
        SELECT id FROM held WHERE kind = 'turn' AND id NOT IN (
          SELECT ot.id FROM ${conversationTurns} ot
          JOIN ${conversationTopics} tp ON tp.id = ot.topic_id
          JOIN ${conversations} oc ON oc.id = ot.conversation_id
          WHERE ot.id IN (SELECT id FROM held WHERE kind = 'turn')
            AND ${channelKindOf(sql`oc`)} = 'public_channel'
            AND NOT ${topicHidden("tp")})
        UNION ALL
        SELECT id FROM read_closed
        UNION ALL
        SELECT shown.turn_id FROM shown
        WHERE shown.hidden OR shown.id IN (SELECT id FROM read_closed)
      )
      SELECT asked.id::text AS id FROM asked
      WHERE NOT EXISTS (SELECT 1 FROM held JOIN closed ON closed.id = held.id
        WHERE held.place = asked.id)`),
  );
  return new Set(rows.map(({ id }) => id));
}
