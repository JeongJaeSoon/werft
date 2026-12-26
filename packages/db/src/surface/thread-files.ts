import { SLACK_FEATURES } from "@werft-ai/contracts";
import type { SessionThread, ThreadFileStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attemptChecksFiles, fromTurns } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackAppCanSql } from "./slack-app-features.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";

export function createPostgresThreadFiles(db: Database): ThreadFileStore {
  return {
    async threadOf({ sessionId, attemptId }) {
      const [row] = rowsOf<SessionThread>(
        await db.execute(sql`
          SELECT l.workspace_id AS "workspaceId", l.agent_id AS "agentId",
            i.team_id AS "teamId", l.channel_id AS "channelId",
            l.thread_id AS "threadTs",
            coalesce(b.surface_kind = 'dm', false) AS dm,
            (SELECT max(t.sequence) ${fromTurns("t")}
              WHERE t.session_id = l.session_id AND t.attempt_id = ${attemptId}
                AND t.status = 'running') AS turn
          FROM session_links l
          JOIN slack_installations i ON i.id = l.installation_id
          JOIN slack_apps a ON a.app_id = i.app_id
          LEFT JOIN surface_bindings b ON b.id = l.surface_binding_id
          WHERE l.session_id = ${sessionId}::uuid AND l.closed_at IS NULL
            AND l.thread_id <> '' AND i.status <> 'revoked'
            AND i.team_id IS NOT NULL
            AND ${slackAppCanSql(sql`a.bot_scopes`, SLACK_FEATURES.files)}
            AND ${attemptChecksFiles(sql`${attemptId}`)}
          ORDER BY l.role = 'primary' DESC, l.created_at DESC LIMIT 1`),
      );
      return row ?? null;
    },

    open(sessionId, { workspaceId, teamId, channelId, turn }, file) {
      const place = { teamId, channelId, ts: file.post.ts };
      return db.transaction(async (tx) => {
        await recordSlackPostAuthors(tx, workspaceId, [
          { place, writer: { kind: "slack_user", id: file.post.slackUserId } },
        ]);
        // None for a post with a delete mark, which has no row.
        const opened = rowsOf<{ file_id: string }>(
          await tx.execute(sql`
            INSERT INTO session_opened_files (session_id, file_id,
              turn_sequence, workspace_id, team_id, channel_id, ts, name)
            SELECT ${sessionId}::uuid, ${file.id}, ${turn}, p.workspace_id,
              p.team_id, p.channel_id, p.ts, ${file.name}
            FROM slack_post_authors p
            WHERE (p.workspace_id, p.team_id, p.channel_id, p.ts)
              = (${workspaceId}::uuid, ${teamId}, ${channelId}, ${place.ts})
            ON CONFLICT (session_id, file_id)
              DO UPDATE SET name = excluded.name
            RETURNING file_id`),
        );
        return opened.length > 0;
      });
    },
  };
}
