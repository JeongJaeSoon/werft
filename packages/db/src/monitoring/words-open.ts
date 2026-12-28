import { type SQL, sql } from "drizzle-orm";
import {
  andOfGiver,
  channelKindOf,
  codeChannelOpenTo,
  inPublicChannel,
  openedToLiveTeam,
  openToWorkspace,
  shareChangedAt,
  shareScope,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  sessionHiddenAt,
  topicHidden,
  wasRead,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import {
  sessionAlias,
  sessionCleanedUp,
  sessionCleanupHid,
  sessionNarrowed,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { turnsShownIn } from "./turns-shown.ts";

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

/** The sessions in these channels and threads. */
const tasksNear = (conversationIds: SQL, topicIds: SQL) => sql`
  SELECT cs.parent_conversation_id AS conversation_id, NULL::uuid AS topic_id,
    cs.id
  FROM sessions cs
  WHERE cs.parent_conversation_id = ANY(${conversationIds})
  UNION ALL
  SELECT NULL, lt.id, l.session_id FROM conversation_topics lt
  JOIN slack_installations i ON i.workspace_id = lt.workspace_id
    AND i.team_id = lt.slack_team_id
  JOIN session_links l ON l.installation_id = i.id
    AND l.agent_id = lt.agent_id AND l.session_id IS NOT NULL
    AND l.surface_ref = lt.slack_channel_id || ':' || lt.slack_thread_ts
  WHERE lt.id = ANY(${topicIds})`;

const epoch = (at: SQL) => sql`extract(epoch FROM ${at})::float8`;
const uuids = (ids: Iterable<string>) =>
  sql`${`{${[...ids].join(",")}}`}::uuid[]`;

type Task = {
  id: string;
  created_at: number;
  /** When it was hidden or left its channel: a turn begun after was not shown it. */
  gone_at: number | null;
};

/**
 * Of these channels the tasks that not every admin may open, and of these
 * threads every task: each by its channel's or its thread's id.
 */
async function tasksIn(
  db: Database,
  conversationIds: string[],
  topicIds: string[],
): Promise<Map<string, Task[]>> {
  const rows = rowsOf<Task & { place: string }>(
    await db.execute(sql`
      WITH near AS MATERIALIZED (
        ${tasksNear(uuids(conversationIds), uuids(topicIds))}
      ), open AS MATERIALIZED ${sessionsOpen(sql`SELECT id FROM near`)}
      SELECT coalesce(near.conversation_id, near.topic_id)::text AS place,
        s.id::text AS id,
        ${epoch(sql`s.created_at`)} AS created_at, ${epoch(sql`least(
          (SELECT cu.deleted_at FROM session_cleanups cu
            WHERE cu.session_id = s.id AND ${sessionCleanupHid(sql`s.id`)}),
          ${sessionHiddenAt(sql`s.id`)},
          CASE WHEN ${sessionNarrowed(sessionAlias("s"))} THEN
            ${shareChangedAt(sql`s.id`)} END)`)} AS gone_at
      FROM near JOIN sessions s ON s.id = near.id
      WHERE near.topic_id IS NOT NULL OR s.id NOT IN (SELECT id FROM open)`),
  );
  const tasks = new Map(
    [...conversationIds, ...topicIds].map((id): [string, Task[]] => [id, []]),
  );
  for (const row of rows) tasks.get(row.place)?.push(row);
  return tasks;
}

/** What one place read itself, and the places whose words it holds. */
type Read = { closed: boolean; from: WordsPlace[] };

const CLOSED: Read = { closed: true, from: [] };
const turn = (id: string): WordsPlace => ({ kind: "turn", id });
const session = (id: string): WordsPlace => ({ kind: "session", id });

/** The earlier turns of its topic a turn names; each of them names more. */
const EARLIER_AT_ONCE = 50;

/**
 * What conversations' turns read, each with what it goes on from: its topic's
 * turns before it, the work they handed on, whose answers they were told, the
 * turns it was shown, and its thread's tasks.
 */
function turnReads(db: Database) {
  const shownTo = turnsShownIn(db);
  const tasksOf = new Map<string, Task[]>();
  return async (ids: string[]): Promise<Map<string, Read>> => {
    const rows = rowsOf<{
      id: string;
      conversation_id: string;
      topic_id: string;
      over: number;
      began: number;
      closed: boolean;
      reads_turns: boolean;
      reads_tasks: boolean;
      earlier: string[];
      handed: string[];
    }>(
      await db.execute(sql`
        SELECT t.id::text AS id, t.conversation_id::text AS conversation_id,
          t.topic_id::text AS topic_id, ${epoch(OVER)} AS over,
          ${epoch(BEGAN)} AS began, NOT (
            ${channelKindOf(sql`oc`)} IS NOT DISTINCT FROM 'public_channel'
            AND NOT ${topicHidden("tp")}) OR ${turnGivenClosed} AS closed,
          ${called(sql`'read_turns'`)} AS reads_turns,
          ${called(sql`'list_open_tasks', 'read_task_progress'`)} AS reads_tasks,
          ARRAY(SELECT p.id::text FROM conversation_turns p
            WHERE p.topic_id = t.topic_id AND p.id <> t.id
              AND p.created_at <= ${OVER}
            ORDER BY p.created_at DESC, p.id LIMIT ${EARLIER_AT_ONCE}) AS earlier,
          ARRAY(SELECT h.receiver_session_id::text FROM agent_handoffs h
            WHERE h.giver_topic_id = t.topic_id
              AND h.receiver_session_id IS NOT NULL
              AND h.created_at <= ${OVER}) AS handed
        FROM conversation_turns t
        JOIN conversation_topics tp ON tp.id = t.topic_id
        JOIN conversations oc ON oc.id = t.conversation_id
        WHERE t.id = ANY(${uuids(ids)})`),
    );
    const open = rows.filter((row) => !row.closed);
    const readers = open.filter((row) => row.reads_tasks);
    const unread = (of: string[]) =>
      [...new Set(of)].filter((id) => !tasksOf.has(id));
    const channels = unread(readers.map((row) => row.conversation_id));
    const threads = unread(readers.map((row) => row.topic_id));
    if (channels.length + threads.length > 0) {
      for (const [id, tasks] of await tasksIn(db, channels, threads)) {
        tasksOf.set(id, tasks);
      }
    }
    const reads = new Map<string, Read>();
    // The newest first: what is read for one holds what those before it need.
    for (const row of open.sort((a, b) => b.over - a.over)) {
      const tasks = (row.reads_tasks ? [row.conversation_id, row.topic_id] : [])
        .flatMap((id) => tasksOf.get(id) ?? [])
        .filter(
          (task) =>
            task.created_at <= row.over &&
            (task.gone_at === null || task.gone_at > row.began),
        );
      const shown = row.reads_turns
        ? await shownTo({ ...row, conversationId: row.conversation_id })
        : [];
      if (shown === null) continue;
      reads.set(row.id, {
        closed: false,
        from: [
          ...[...row.earlier, ...shown].map(turn),
          ...[...row.handed, ...tasks.map((task) => task.id)].map(session),
        ],
      });
    }
    return reads;
  };
}

/**
 * What sessions read, each with what it goes on from: the one it was forked
 * from, the turns that gave it work, and both ways, work handed on.
 */
async function sessionReads(
  db: Database,
  sessionIds: string[],
): Promise<Map<string, Read>> {
  const ids = uuids(sessionIds);
  const open = rowsOf<{ id: string }>(
    await db.execute(
      sql`SELECT o.id::text AS id FROM ${sessionsOpen(sql`SELECT unnest(${ids})`)} o`,
    ),
  );
  const reads = new Map(
    open.map(({ id }): [string, Read] => [id, { closed: false, from: [] }]),
  );
  const from = rowsOf<WordsPlace & { of: string }>(
    await db.execute(sql`
      SELECT s.id::text AS of, 'session' AS kind,
        s.forked_from_session_id::text AS id
      FROM sessions s
      WHERE s.id = ANY(${ids}) AND s.forked_from_session_id IS NOT NULL
      UNION ALL
      SELECT p.routed_session_id::text, 'turn', p.id::text
      FROM sessions s JOIN conversation_turns p
        ON p.conversation_id = s.parent_conversation_id
        AND p.routed_session_id = s.id
      WHERE s.id = ANY(${ids})
      UNION ALL
      SELECT o.session_id::text, 'turn', o.turn_id::text
      FROM conversation_turn_sessions o WHERE o.session_id = ANY(${ids})
      UNION ALL
      SELECT tp.started_session_id::text, 'turn', tp.turn_id::text
      FROM task_proposals tp
      WHERE tp.started_session_id = ANY(${ids}) AND tp.turn_id IS NOT NULL
      UNION ALL
      SELECT h.giver_session_id::text, 'session', h.receiver_session_id::text
      FROM agent_handoffs h
      WHERE h.giver_session_id = ANY(${ids})
        AND h.receiver_session_id IS NOT NULL
      UNION ALL
      SELECT h.receiver_session_id::text,
        CASE WHEN h.giver_turn_id IS NULL THEN 'session' ELSE 'turn' END,
        coalesce(h.giver_turn_id, h.giver_session_id)::text
      FROM agent_handoffs h WHERE h.receiver_session_id = ANY(${ids})`),
  );
  for (const { of, kind, id } of from) reads.get(of)?.from.push({ kind, id });
  return reads;
}

/**
 * How many places are gone through for one. What goes on from more is not
 * known to have read only what every admin may open.
 */
export const WORDS_FROM_AT_MOST = 1_000;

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
  const keyOf = ({ kind, id }: WordsPlace) => `${kind}:${id}`;
  const reads = new Map<string, Read>();
  const readTurns = turnReads(db);
  const open = new Set<string>();
  let walks = places
    .filter(({ id }) => UUID.test(id))
    .map(({ kind, id }) => {
      const place = { kind, id: id.toLowerCase() };
      return { id: place.id, seen: new Set([keyOf(place)]), next: [place] };
    });
  while (walks.length > 0) {
    const unread = new Map<string, WordsPlace>();
    walks = walks.filter((walk) => {
      const waiting: WordsPlace[] = [];
      for (let at = walk.next.pop(); at; at = walk.next.pop()) {
        const read = reads.get(keyOf(at));
        if (read === undefined) {
          waiting.push(at);
          continue;
        }
        if (read.closed) return false;
        for (const before of read.from) {
          const key = keyOf(before);
          if (walk.seen.has(key)) continue;
          walk.seen.add(key);
          walk.next.push(before);
        }
        if (walk.seen.size > WORDS_FROM_AT_MOST) return false;
      }
      for (const place of waiting) unread.set(keyOf(place), place);
      walk.next = waiting;
      if (waiting.length === 0) open.add(walk.id);
      return waiting.length > 0;
    });
    const idsOf = (kind: WordsPlace["kind"]) =>
      [...unread.values()].flatMap((at) => (at.kind === kind ? [at.id] : []));
    const [turnIds, sessionIds] = [idsOf("turn"), idsOf("session")];
    const read = {
      turn: turnIds.length > 0 ? await readTurns(turnIds) : null,
      session:
        sessionIds.length > 0 ? await sessionReads(db, sessionIds) : null,
    };
    for (const [key, { kind, id }] of unread) {
      reads.set(key, read[kind]?.get(id) ?? CLOSED);
    }
  }
  return open;
}
