import type { TurnFile } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { collectObjectsAgain } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// The files attached to the Slack posts a session's turns took as their own
// input (`slack_post_authors.files`). A post reaches a turn by the rules its
// text did, and its files go with it; a deleted post keeps no row, so its
// files are no session's from then on.

/** A file as its post's row keeps it: what Slack calls it, never its bytes. */
export type SlackPostFile = { id: string; name: string | null };

const filesOf = (sessionId: string) => sql`
  SELECT t.sequence, s.workspace_id, s.agent_release_id, p.ts, file.position,
    file.value->>'id' AS id, file.value->>'name' AS name
  FROM turns t
  JOIN sessions s ON s.id = t.session_id
  CROSS JOIN LATERAL jsonb_array_elements(t.sources->'direct') source
  JOIN slack_post_authors p ON p.workspace_id = s.workspace_id
    AND p.team_id = source.value->>'team_id'
    AND p.channel_id = source.value->>'channel_id'
    AND p.ts = source.value->>'ts'
  CROSS JOIN LATERAL jsonb_array_elements(p.files)
    WITH ORDINALITY AS file (value, position)
  WHERE t.session_id = ${sessionId}::uuid
    AND jsonb_typeof(t.sources->'direct') = 'array'
    AND p.files IS NOT NULL`;

export function createPostgresSessionFiles(db: Database) {
  return {
    /**
     * The files of the session's messages up to the turn, each once, in the
     * order they were posted. Marked as the turn's own: those of its message
     * and of the posts that answered what it asked, and for a turn carrying a
     * parked one on, that one's.
     */
    async upToTurn(sessionId: string, turn: number): Promise<TurnFile[]> {
      const rows = rowsOf<{ id: string; name: string | null; own: boolean }>(
        await db.execute(sql`
          SELECT id, max(name) AS name, bool_or(sequence = ${turn}
            OR sequence = (SELECT parked.sequence FROM turn_continuations c
              JOIN turns t ON t.id = c.turn_id
              JOIN turns parked ON parked.id = c.parked_turn_id
              WHERE t.session_id = ${sessionId}::uuid
                AND t.sequence = ${turn})) AS own
          FROM (${filesOf(sessionId)}) f WHERE sequence <= ${turn}
          GROUP BY id ORDER BY min(ts), min(position), id`),
      );
      return rows.map(({ id, name, own }) => ({
        id,
        name,
        ...(own ? { this_turn: true as const } : {}),
      }));
    },
    /** Whose app reads the file; null for one no message of the session has. */
    async reader(
      sessionId: string,
      fileId: string,
    ): Promise<{ workspaceId: string; agentId: string } | null> {
      const [row] = rowsOf<{ workspace_id: string; agent_id: string }>(
        await db.execute(sql`
          SELECT f.workspace_id, r.agent_id FROM (${filesOf(sessionId)}) f
          JOIN agent_releases r ON r.id = f.agent_release_id
          WHERE f.id = ${fileId} LIMIT 1`),
      );
      return row === undefined
        ? null
        : { workspaceId: row.workspace_id, agentId: row.agent_id };
    },
    /** The files the session's object store may keep. */
    async kept(sessionId: string): Promise<ReadonlySet<string>> {
      const rows = rowsOf<{ id: string }>(
        await db.execute(
          sql`SELECT DISTINCT id FROM (${filesOf(sessionId)}) f`,
        ),
      );
      return new Set(rows.map(({ id }) => id));
    },
  };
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
