import type {
  TurnFile,
  TurnFileHeld,
  TurnFileUnread,
  TurnUnreadFile,
} from "@werft-ai/contracts";
import type { TurnRecord } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  collectObjectsAgain,
  collectObjectsOfSessionsAgain,
  fromHiddenThread,
  messageTurnIs,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { noteGiven, unnotedFiles } from "./file-origins.ts";
import { standingTurns } from "./withheld-files.ts";

// The files attached to the Slack posts a session's turns took as their own
// input (`slack_post_authors.files`, and `slack_held_files` for those no
// session may read), and those of its thread's earlier posts a turn opened
// (`session_opened_files`). A post reaches a turn by the rules its text did,
// and its files go with it; a deleted post keeps no row, so its files are no
// session's from then on. With them, the files of messages sent from the
// console (`message_files`).

const onlyReadIn = (sources: SQL) => sql`coalesce(${sources}->'inherited'
  @> jsonb_build_array(jsonb_build_object('team_id', p.team_id,
    'channel_id', p.channel_id, 'ts', p.ts)), false)`;

// The Slack threads session `s` is of: its own, and the one whose agent handed
// it the work.
const threadsOfSession = sql`
  SELECT l.channel_id, l.thread_id FROM session_links l
  WHERE l.session_id = s.id
  UNION ALL
  SELECT l.channel_id, l.thread_id FROM agent_handoffs h
  JOIN session_links l ON l.session_id = h.giver_session_id
  WHERE h.receiver_session_id = s.id
  UNION ALL
  SELECT given.slack_channel_id, given.slack_thread_ts FROM agent_handoffs h
  JOIN conversation_topics given ON given.id = h.giver_topic_id
  WHERE h.receiver_session_id = s.id`;

/**
 * Whether post `p` asked an agent in a thread of session `s`, or in a DM. A
 * post with files has asked one somewhere: they are kept for no other.
 */
const askedInItsThread = sql`EXISTS (
  SELECT 1 FROM agents a
  JOIN conversation_topics tp ON tp.agent_id = a.id
    AND tp.slack_team_id = p.team_id AND tp.slack_channel_id = p.channel_id
  WHERE a.workspace_id = s.workspace_id
    AND (tp.conversation_kind = 'dm'
      OR (tp.slack_channel_id, tp.slack_thread_ts) IN (${threadsOfSession}))
    AND (EXISTS (SELECT 1 FROM conversation_inputs i
        WHERE i.topic_id = tp.id AND i.workspace_id = s.workspace_id
          AND i.slack_team_id = p.team_id
          AND i.slack_channel_id = p.channel_id AND i.slack_ts = p.ts)
      OR EXISTS (SELECT 1 FROM conversation_turns ct
        WHERE ct.topic_id = tp.id AND ct.requester_kind <> 'agent'
          AND ct.sources->'direct' @> jsonb_build_array(jsonb_build_object(
            'team_id', p.team_id, 'channel_id', p.channel_id, 'ts', p.ts))
          AND NOT ${onlyReadIn(sql`ct.sources`)})))`;

// Whether turn `t` was asked by post `p`, or the post asked in its thread. The
// posts a proposal was made from are named as if they had asked.
const asksFor = sql`(
  (NOT ${onlyReadIn(sql`t.sources`)} AND NOT EXISTS (
    SELECT 1 FROM task_proposal_sources ps
    WHERE (ps.workspace_id, ps.team_id, ps.channel_id, ps.ts)
      = (p.workspace_id, p.team_id, p.channel_id, p.ts)))
  OR (t.slack_message->>'channel_id', t.slack_message->>'ts')
    = (p.channel_id, p.ts)
  OR ${askedInItsThread})`;

/**
 * The session's files: those of the posts that asked for its turns. `all`
 * counts in those of a post that was only read, which are still to be deleted
 * with what the turn took, and those from an earlier thread hidden now.
 */
const filesOf = (sessionId: SQL, all = false) => sql`
  SELECT t.sequence, s.workspace_id, s.agent_release_id, p.ts, file.position,
    file.id, file.name, file.held
  FROM turns t
  JOIN sessions s ON s.id = t.session_id
  CROSS JOIN LATERAL jsonb_array_elements(t.sources->'direct') source
  JOIN slack_post_authors p ON p.workspace_id = s.workspace_id
    AND p.team_id = source.value->>'team_id'
    AND p.channel_id = source.value->>'channel_id'
    AND p.ts = source.value->>'ts'
  CROSS JOIN LATERAL (
    SELECT one.value->>'id' AS id, one.value->>'name' AS name,
      NULL::text AS held, one.position
    FROM jsonb_array_elements(p.files)
      WITH ORDINALITY AS one (value, position)
    UNION ALL
    SELECT h.file_id, h.name, h.held, h.position FROM slack_held_files h
    WHERE (h.workspace_id, h.team_id, h.channel_id, h.ts)
      = (p.workspace_id, p.team_id, p.channel_id, p.ts)
  ) file
  WHERE t.session_id = ${sessionId}
    AND jsonb_typeof(t.sources->'direct') = 'array'
    ${all ? sql`` : sql`AND ${asksFor}`}
  UNION ALL
  SELECT o.turn_sequence, o.workspace_id, s.agent_release_id, o.ts, 1,
    o.file_id, o.name, NULL
  FROM session_opened_files o
  JOIN sessions s ON s.id = o.session_id
  WHERE o.session_id = ${sessionId}
  UNION ALL
  SELECT t.sequence, m.workspace_id, s.agent_release_id,
    extract(epoch FROM m.created_at)::text, m.position, m.id, m.name, NULL
  FROM message_files m
  JOIN sessions s ON s.id = m.session_id
  JOIN turns t ON t.session_id = m.session_id
    AND ${messageTurnIs(sql`t`, sql`m.turn_sequence`)}
  WHERE m.session_id = ${sessionId}
    ${all ? sql`` : sql`AND NOT ${fromHiddenThread(sql`m`)}`}`;

const idOf = (sessionId: string) => sql`${sessionId}::uuid`;

/**
 * How many files of the session its agent could not read, though its app may
 * read files: where it may not, the thread is told nothing and the session
 * page says why.
 */
export const unreadFileCount = (sessionId: SQL) => sql`(
  CASE WHEN EXISTS (SELECT 1 FROM session_unread_files u
    WHERE u.session_id = ${sessionId} AND u.reason <> 'no_permission')
  THEN (SELECT count(DISTINCT f.id)::int FROM (${filesOf(sessionId)}) f
    JOIN session_unread_files u ON u.session_id = ${sessionId}
      AND u.file_id = f.id AND u.reason <> 'no_permission')
  ELSE 0 END)`;

export function createPostgresSessionFiles(db: Database) {
  return {
    /**
     * The files of the session's messages up to the turn, each once, in the
     * order they were posted. Marked as the turn's own: those of its message
     * and of the posts that answered what it asked, and for a turn carrying a
     * parked one on, that one's.
     */
    async upToTurn(sessionId: string, turn: number): Promise<TurnFile[]> {
      const stands = await standingTurns(db, sessionId);
      const rows = rowsOf<{ id: string; name: string | null; own: boolean }>(
        await db.execute(sql`
          SELECT id, max(name) AS name, bool_or(sequence = ${turn}
            OR sequence = (SELECT parked.sequence FROM turn_continuations c
              JOIN turns t ON t.id = c.turn_id
              JOIN turns parked ON parked.id = c.parked_turn_id
              WHERE t.session_id = ${sessionId}::uuid
                AND t.sequence = ${turn})) AS own
          FROM (${filesOf(idOf(sessionId))}) f WHERE sequence <= ${turn}
            AND ${stands(sql`sequence`)}
          GROUP BY id ORDER BY min(ts), min(position), id`),
      );
      return rows.map(({ id, name, own }) => ({
        id,
        name,
        ...(own ? { this_turn: true as const } : {}),
      }));
    },
    /**
     * The digests of files from threads deleted since. A copy of a session, or
     * one given work by it, has what it had in its own workspace.
     */
    async erased(sessionId: string): Promise<string[]> {
      const rows = rowsOf<{ sha256: string }>(
        await db.execute(sql`
          WITH RECURSIVE came(id) AS (
            SELECT ${sessionId}::uuid
            UNION
            SELECT of.id FROM came JOIN LATERAL (
              SELECT s.forked_from_session_id AS id FROM sessions s
              WHERE s.id = came.id
              UNION ALL
              SELECT h.giver_session_id FROM agent_handoffs h
              WHERE h.receiver_session_id = came.id
            ) of ON of.id IS NOT NULL
          )
          SELECT DISTINCT o.file_sha256 AS sha256
          FROM came JOIN session_file_origins o ON o.session_id = came.id
          WHERE o.scope = 'sent' AND o.ts IS NULL
          ORDER BY 1`),
      );
      return rows.map(({ sha256 }) => sha256);
    },
    /**
     * Whose app reads the file, or why nobody's does, when every message of
     * the session that has it holds it; null for one no message has, or only
     * one of a deleted request.
     */
    async reader(
      sessionId: string,
      fileId: string,
    ): Promise<{
      workspaceId: string;
      agentId: string;
      held: TurnFileHeld | null;
    } | null> {
      const stands = await standingTurns(db, sessionId);
      const [row] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        held: TurnFileHeld | null;
      }>(
        await db.execute(sql`
          SELECT f.workspace_id, r.agent_id, f.held
          FROM (${filesOf(idOf(sessionId))}) f
          JOIN agent_releases r ON r.id = f.agent_release_id
          WHERE f.id = ${fileId} AND ${stands(sql`f.sequence`)}
          ORDER BY f.held NULLS FIRST LIMIT 1`),
      );
      return row === undefined
        ? null
        : {
            workspaceId: row.workspace_id,
            agentId: row.agent_id,
            held: row.held,
          };
    },
    /**
     * The files whose content is still to be noted (`noteGiven`), by id, each
     * with whether it is noted that it could not be read.
     */
    unnoted: async (sessionId: string): Promise<ReadonlyMap<string, boolean>> =>
      new Map(
        [...(await unnotedFiles(db, sessionId))].map(([id, { unread }]) => [
          id,
          unread,
        ]),
      ),
    /**
     * Keeps the digest of what is in the file, by which a copy of it goes
     * once each request that had it attached is deleted; null for one that
     * could not be read, when all written since then does.
     */
    noteGiven: (
      sessionId: string,
      file: { id: string; sha256: string | null },
    ) => noteGiven(db, sessionId, file),
    /** Keeps why the file could not be read, or that it was (null). */
    async noteUnread(
      sessionId: string,
      fileId: string,
      reason: TurnFileUnread | null,
    ): Promise<void> {
      await db.execute(
        reason === null
          ? sql`DELETE FROM session_unread_files
              WHERE session_id = ${sessionId}::uuid AND file_id = ${fileId}`
          : sql`INSERT INTO session_unread_files (session_id, file_id, reason)
              VALUES (${sessionId}::uuid, ${fileId}, ${reason})
              ON CONFLICT (session_id, file_id)
              DO UPDATE SET reason = EXCLUDED.reason`,
      );
    },
    /** The files the session's object store may keep. */
    async kept(sessionId: string): Promise<ReadonlySet<string>> {
      const rows = rowsOf<{ id: string }>(
        await db.execute(
          sql`SELECT DISTINCT id FROM (${filesOf(idOf(sessionId), true)}) f
            WHERE held IS NULL`,
        ),
      );
      return new Set(rows.map(({ id }) => id));
    },
  };
}

/** The turns with the files of their messages the agent could not read. */
export async function withUnreadFiles<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const rows = rowsOf<TurnUnreadFile & { sequence: number }>(
    await db.execute(sql`
      SELECT f.sequence, max(f.name) AS name, u.reason
      FROM session_unread_files u
      JOIN (${filesOf(idOf(sessionId))}) f ON f.id = u.file_id
      WHERE u.session_id = ${sessionId}::uuid
      GROUP BY f.sequence, f.id, u.reason
      ORDER BY f.sequence, min(f.ts), min(f.position), f.id`),
  );
  if (rows.length === 0) return records;
  return records.map((turn) => {
    const unread_files = rows
      .filter(({ sequence }) => sequence === Number(turn.turn_id))
      .map(({ name, reason }) => ({ name, reason }));
    return unread_files.length === 0 || turn.source_deleted_at !== null
      ? turn
      : { ...turn, unread_files };
  });
}

/**
 * Forgets a file deleted in Slack: no message has it from here, and the next
 * collection of the sessions that took it lets its stored copy go.
 */
export async function dropSlackFile(
  db: Database,
  file: { teamId: string; workspaceId: string; fileId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    const it = sql`workspace_id = ${file.workspaceId}::uuid
      AND team_id = ${file.teamId} AND file_id = ${file.fileId}`;
    await tx.execute(sql`DELETE FROM slack_held_files WHERE ${it}`);
    const opened = rowsOf<{ session_id: string }>(
      await tx.execute(sql`DELETE FROM session_opened_files WHERE ${it}
        RETURNING session_id`),
    );
    await collectObjectsOfSessionsAgain(
      tx,
      opened.map((row) => row.session_id),
    );
    const posts = rowsOf<{ channel_id: string; ts: string }>(
      await tx.execute(sql`
        UPDATE slack_post_authors SET files = NULLIF(
          jsonb_path_query_array(files, '$[*] ? (@.id != $id)',
            jsonb_build_object('id', ${file.fileId}::text)), '[]'::jsonb)
        WHERE workspace_id = ${file.workspaceId}::uuid
          AND team_id = ${file.teamId}
          AND files @> jsonb_build_array(
            jsonb_build_object('id', ${file.fileId}::text))
        RETURNING channel_id, ts`),
    );
    for (const post of posts) {
      await collectAgain(tx, {
        workspaceId: file.workspaceId,
        teamId: file.teamId,
        channelId: post.channel_id,
        ts: post.ts,
      });
    }
  });
}

/**
 * Has the collection of stored objects look again at the sessions that took
 * the post, one it had settled included.
 */
export async function collectAgain(
  tx: Database,
  post: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    ts: string;
  },
): Promise<void> {
  await collectObjectsAgain(tx, post.workspaceId, {
    team_id: post.teamId,
    channel_id: post.channelId,
    ts: post.ts,
  });
}
