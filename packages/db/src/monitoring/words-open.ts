import type { ConversationReadTool } from "@werft-ai/contracts";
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
import { topicHidden, wasRead } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import {
  sessionAlias,
  sessionCleanedUp,
  threadOfTalk,
  wordsFrom,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

/** Where words were said: a session, or a turn of a conversation outside any. */
export type WordsPlace = {
  readonly kind: "session" | "turn";
  readonly id: string;
};

/**
 * Whether the Slack channel of `ch`, a row with a workspace_id, team_id and
 * channel_id, is known to be public now: a live binding says so, and a bot is
 * in it. `unrecorded` is what it comes to where no live binding says whether
 * one is.
 */
const publicNow = (ch: SQL, unrecorded: boolean): SQL => sql`(
  ${channelKindOf(ch)} IS NOT DISTINCT FROM 'public_channel'
  AND (SELECT count(*) > 0
      AND coalesce(bool_or(b.membership = 'joined'), ${sql.raw(String(unrecorded))})
    FROM surface_bindings b
    JOIN slack_installations i ON i.id = b.installation_id
    WHERE b.workspace_id = ${ch}.workspace_id AND i.team_id = ${ch}.team_id
      AND b.external_surface_id = ${ch}.channel_id
      AND b.surface_kind = 'public_channel' AND b.revoked_at IS NULL))`;

// What `sessionVisibleTo` comes to for every owner of the workspace, whoever
// they are and whichever channels they are in: the one scope that names nobody,
// asked for in a public channel, or in none and left to a team that is still
// there. A scope or a channel kind not known here is closed, and so is a
// channel no bot is in now.
const sessionOpen: SQL = sql`(${shareScope} = 'workspace'
  AND ((${inPublicChannel} AND EXISTS (SELECT 1 FROM conversations pc
      WHERE pc.id = ${sessions}.parent_conversation_id
        AND ${publicNow(sql`pc`, true)}))
    OR (${sessions}.parent_conversation_id IS NULL
    AND (${openToWorkspace} OR ${openedToLiveTeam})))
  AND ${codeChannelOpenTo(sql`${sessions}.id`, [])}
  AND NOT ${sessionCleanedUp(sql`sessions.id`)})`;

/**
 * Whether a row of `of` names a Slack channel that is not known to be public
 * now, one a search found posts in too.
 */
const closedChannelIn = (of: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM (${of}) ch WHERE NOT ${publicNow(sql`ch`, false)})`;

/** The ids of the channels a search found posts in, of a `found_by_search`. */
const searchedIn = (found: SQL): SQL => sql`(
  SELECT hit ->> 'id' FROM jsonb_array_elements(${found} -> 'search') hit)`;

/**
 * Whether the session `s` was itself given what not every owner may open: the
 * posts of a channel, a folder of memory, or other work of its agent, which it
 * found as the person who asked may see it. What nothing tells of counts.
 */
const sessionGivenClosed = sql`(
  (s.closed_to_guests AND s.told_channel_ids IS NULL)
  OR EXISTS (SELECT 1 FROM agent_work_reads wr WHERE wr.session_id = s.id)
  OR ${closedChannelIn(sql`
    SELECT s.workspace_id, sc.team_id, told.id AS channel_id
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

// A conversation's turn, as the rows below read it: it read nothing after its
// end.
const OVER = sql`coalesce(t.ended_at, now())`;

/**
 * The read tools that tell a turn no more than its own public channel's posts.
 * A turn that called any other told of what it is not known who may open:
 * other turns' answers, names a model gave tasks, notes left for later.
 */
const OPEN_READS = [
  "read_thread",
  "read_channel_summary",
] as const satisfies readonly ConversationReadTool[];

/**
 * Whether the turn's permit tells of a call of any tool but those, its reads
 * of channels and its decision. Only some tools are named on it, and every
 * call is counted: one no name accounts for may have read anything.
 */
const calledAnother = sql`EXISTS (
  SELECT 1 FROM conversation_turn_permits permit WHERE permit.turn_id = t.id
    AND (permit.read_tools IS NULL
      OR NOT permit.read_tools <@ ARRAY[${sqlLiterals(OPEN_READS)}]
      OR permit.tool_calls > cardinality(permit.read_tools)
        + (t.decision IS NOT NULL)::int
        + (SELECT count(DISTINCT cr.method) FROM conversation_turn_channel_reads cr
          WHERE cr.turn_id = t.id)))`;

/**
 * Whether the conversation's turn `t`, of the topic `tp` of `oc`, was itself
 * given what not every owner may open. Its channel's having a folder of memory
 * counts, whether the turn was handed it (`memory_folder_ids`) or not; so does
 * a delete of the channel's records since its topic began, which may have taken
 * a turn it goes on from, and work its topic handed on, whose answers it was
 * told. A turn with no permit called no model.
 */
const turnGivenClosed = sql`(
  ${calledAnother}
  OR coalesce(oc.records_deleted_at >= tp.created_at, false)
  OR EXISTS (SELECT 1 FROM agent_handoffs h
    WHERE h.giver_topic_id = t.topic_id AND h.created_at <= ${OVER})
  OR ${closedChannelIn(sql`
    SELECT t.workspace_id, cr.team_id, cr.channel_id
    FROM conversation_turn_channel_reads cr
    WHERE cr.turn_id = t.id AND ${wasRead(sql`cr.refused`)}
    UNION ALL
    SELECT t.workspace_id, fc.team_id, hits.id
    FROM ${searchedIn(sql`t.found_by_search`)} hits(id)
    JOIN conversations fc ON fc.id = t.conversation_id`)}
  OR EXISTS (SELECT 1 FROM conversations mc
    JOIN memory_folders mf ON mf.agent_id = mc.agent_id
      AND mf.slack_team_id = mc.team_id AND mf.channel_id = mc.channel_id
    WHERE mc.id = t.conversation_id AND mf.created_at <= ${OVER}))`;

/**
 * Whether turns of the session `s`'s channel, begun since `since`, may have
 * been deleted: with the channel's records, or with a hidden conversation.
 */
const turnsDeletedSince = (since: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM conversations pc
  WHERE pc.id = s.parent_conversation_id AND (
    pc.records_deleted_at >= ${since}
    OR EXISTS (SELECT 1 FROM hidden_conversations hc
      WHERE hc.workspace_id = pc.workspace_id
        AND hc.slack_team_id = pc.team_id AND hc.slack_channel_id = pc.channel_id
        AND hc.state IN ('deleting', 'deleted')
        AND coalesce(hc.deleted_at, now()) >= ${since})))`;

/**
 * Whether what began the session `s`, or gave it work, is not known whole. A
 * session of a conversation is begun by a turn, a proposal, a routine, another
 * session or another agent, and each leaves a row: one with none is of a turn
 * that is gone, or of what is not known here. A thread of a team's talk takes
 * its work from there, which is open to that team alone.
 */
const sessionBegunClosed = sql`(
  ${threadOfTalk(sessionAlias("s"))}
  OR (s.parent_conversation_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM conversation_turn_sessions o
      WHERE o.session_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM task_proposals p
      WHERE p.started_session_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM routine_runs r WHERE r.session_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM agent_handoffs h
      WHERE h.receiver_session_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM ${wordsFrom} w WHERE w.session_id = s.id))
  OR ${turnsDeletedSince(sql`s.created_at`)}
  OR (${turnsDeletedSince(sql`'-infinity'::timestamptz`)}
    AND EXISTS (SELECT 1 FROM routine_runs r WHERE r.session_id = s.id
      AND NOT EXISTS (SELECT 1 FROM routine_proposals rp
        WHERE rp.routine_id = r.routine_id))))`;

/** The ids of those of the sessions `ids` whose words may leave. */
const sessionsOpen = (ids: SQL): SQL => sql`(
  SELECT ${sessions}.id FROM ${sessions} JOIN sessions s ON s.id = ${sessions}.id
  WHERE ${sessions}.id IN (${ids}) AND ${andOfGiver(sessionOpen, sessionOpen)}
    AND NOT ${sessionGivenClosed} AND NOT ${sessionBegunClosed})`;

const uuids = (ids: Iterable<string>) =>
  sql`${`{${[...ids].join(",")}}`}::uuid[]`;

/** What one place read itself, and the places whose words it holds. */
type Read = { closed: boolean; from: WordsPlace[] };

const CLOSED: Read = { closed: true, from: [] };
const turn = (id: string): WordsPlace => ({ kind: "turn", id });

/**
 * The turns of its topic a turn names at once, of those begun before its end
 * and again of those begun before itself. The last of the first and the one
 * next before each lead to every one of them, whatever this is.
 */
const EARLIER_AT_ONCE = 50;

/** What conversations' turns read, each with its topic's turns before it. */
async function turnReads(
  db: Database,
  ids: string[],
): Promise<Map<string, Read>> {
  const rows = rowsOf<{ id: string; closed: boolean; earlier: string[] }>(
    await db.execute(sql`
      SELECT t.id::text AS id, NOT (
          ${publicNow(sql`oc`, true)}
          AND NOT ${topicHidden("tp")}) OR ${turnGivenClosed} AS closed,
        ARRAY((SELECT p.id::text FROM conversation_turns p
          WHERE p.topic_id = t.topic_id AND p.id <> t.id
            AND p.created_at <= ${OVER}
          ORDER BY p.created_at DESC, p.id DESC LIMIT ${EARLIER_AT_ONCE})
          UNION (SELECT p.id::text FROM conversation_turns p
          WHERE p.topic_id = t.topic_id
            AND (p.created_at, p.id) < (t.created_at, t.id)
          ORDER BY p.created_at DESC, p.id DESC LIMIT ${EARLIER_AT_ONCE})
        ) AS earlier
      FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      JOIN conversations oc ON oc.id = t.conversation_id
      WHERE t.id = ANY(${uuids(ids)})`),
  );
  return new Map(
    rows.map(({ id, closed, earlier }) => [
      id,
      closed === false ? { closed, from: earlier.map(turn) } : CLOSED,
    ]),
  );
}

/**
 * What sessions read, each with what it goes on from: the one whose words it
 * holds, the earlier threads whose results and files it was given, the turns
 * and the runs that gave it work, the turn that wrote its routine, those whose
 * reminders it was told, and both ways, work handed on and work a person's
 * own account did for it.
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
  const from = rowsOf<
    Omit<WordsPlace, "id"> & { of: string; id: string | null }
  >(
    await db.execute(sql`
      SELECT w.session_id::text AS of, 'session' AS kind,
        w.source_id::text AS id
      FROM ${wordsFrom} w WHERE w.session_id = ANY(${ids})
      UNION ALL
      SELECT t.session_id::text, 'session', e.value ->> 'session_id'
      FROM turns t
      CROSS JOIN jsonb_array_elements(t.talk_before -> 'earlier') e
      WHERE t.session_id = ANY(${ids}) AND t.sequence = 1
      UNION ALL
      SELECT m.session_id::text, 'session', given.id::text
      FROM message_files m CROSS JOIN unnest(m.from_session_ids) AS given(id)
      WHERE m.session_id = ANY(${ids})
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
      SELECT tp.started_session_id::text,
        CASE WHEN tp.turn_id IS NULL THEN 'session' ELSE 'turn' END,
        coalesce(tp.turn_id, r.session_id)::text
      FROM task_proposals tp LEFT JOIN routine_runs r ON r.id = tp.routine_run_id
      WHERE tp.started_session_id = ANY(${ids})
      UNION ALL
      SELECT r.session_id::text, 'turn', rp.turn_id::text
      FROM routine_runs r JOIN routine_proposals rp ON rp.routine_id = r.routine_id
      WHERE r.session_id = ANY(${ids})
      UNION ALL
      SELECT told.session_id::text, 'turn', f.armed_turn_id::text
      FROM turns told JOIN conversation_follow_ups f ON f.told_turn_id = told.id
      WHERE told.session_id = ANY(${ids})
      UNION ALL
      SELECT h.giver_session_id::text, 'session', h.receiver_session_id::text
      FROM agent_handoffs h
      WHERE h.giver_session_id = ANY(${ids})
        AND h.receiver_session_id IS NOT NULL
      UNION ALL
      SELECT h.receiver_session_id::text, 'session', h.giver_session_id::text
      FROM agent_handoffs h WHERE h.receiver_session_id = ANY(${ids})
      UNION ALL
      SELECT own.session_id::text, 'session', own.of_session_id::text
      FROM session_own_work own WHERE own.session_id = ANY(${ids})
      UNION ALL
      SELECT sp.session_id::text, 'session', sp.from_session_id::text
      FROM session_posts sp WHERE sp.session_id = ANY(${ids})`),
  );
  for (const { of, kind, id } of from) {
    // The run is gone, or a conversation handed it on, whose later turns
    // answer it too.
    if (id === null) reads.set(of, CLOSED);
    else if (reads.get(of)?.closed === false) {
      reads.get(of)?.from.push({ kind, id });
    }
  }
  return reads;
}

/**
 * How many places are gone through for one. What goes on from more is not
 * known to have read only what every owner may open.
 */
export const WORDS_FROM_AT_MOST = 1_000;

/**
 * The ids of those of `places` whose words may be handed to a tool outside
 * Werft as they stand now: those every workspace owner may open in Werft, and
 * that were given, or read, or go on from, nothing any of them may not. Where
 * that is not known, they are not.
 */
export async function wordsOpenIn(
  db: Database,
  places: readonly WordsPlace[],
): Promise<ReadonlySet<string>> {
  const keyOf = ({ kind, id }: WordsPlace) => `${kind}:${id}`;
  const reads = new Map<string, Read>();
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
      turn: turnIds.length > 0 ? await turnReads(db, turnIds) : null,
      session:
        sessionIds.length > 0 ? await sessionReads(db, sessionIds) : null,
    };
    for (const [key, { kind, id }] of unread) {
      reads.set(key, read[kind]?.get(id) ?? CLOSED);
    }
  }
  return open;
}
