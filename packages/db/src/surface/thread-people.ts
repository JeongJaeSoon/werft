import type { ThreadPeopleReader } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type PersonRow = {
  slack_user_id: string | null;
  name: string | null;
  last_wrote_at: Date | string;
  opener: boolean;
};

export function createPostgresThreadPeopleReader(
  db: Database,
): ThreadPeopleReader {
  return {
    async peopleInThread(sessionId) {
      const rows = rowsOf<PersonRow>(
        await db.execute(sql`
          WITH thread AS (
            SELECT sl.installation_id, sl.agent_id, sl.workspace_id,
              sl.created_by, i.team_id, sl.channel_id, sl.thread_id
            FROM session_links sl
            JOIN slack_installations i ON i.id = sl.installation_id
            WHERE sl.session_id = ${sessionId}::uuid AND sl.revoked_at IS NULL
              AND sl.closed_at IS NULL
          ), wrote AS (
            SELECT CASE WHEN ci.requester_kind = 'slack_user'
                THEN ci.requester_id ELSE la.external_user_id END AS slack_user_id,
              ci.received_at
            FROM thread th
            JOIN conversation_topics ct ON ct.agent_id = th.agent_id
              AND ct.slack_team_id = th.team_id
              AND ct.slack_channel_id = th.channel_id
              AND ct.slack_thread_ts = th.thread_id
            JOIN conversation_inputs ci ON ci.topic_id = ct.id
            LEFT JOIN linked_accounts la ON ci.requester_kind = 'user'
              AND la.workspace_id = th.workspace_id
              AND la.user_id::text = ci.requester_id AND la.provider = 'slack'
              AND la.external_tenant = th.team_id AND la.status = 'active'
            WHERE ci.requester_kind IN ('user', 'slack_user')
          )
          SELECT p.slack_user_id, max(u.display_name) AS name,
            max(w.received_at) AS last_wrote_at,
            coalesce(bool_or(u.id = th.created_by), false) AS opener
          FROM thread th
          LEFT JOIN wrote w ON true
          LEFT JOIN slack_people_kinds p ON p.installation_id = th.installation_id
            AND p.slack_user_id = w.slack_user_id AND p.kind = 'member'
          LEFT JOIN linked_accounts la ON la.workspace_id = th.workspace_id
            AND la.provider = 'slack' AND la.external_tenant = th.team_id
            AND la.external_user_id = p.slack_user_id AND la.status = 'active'
          LEFT JOIN users u ON u.id = la.user_id
          GROUP BY p.slack_user_id
          ORDER BY last_wrote_at DESC NULLS LAST, p.slack_user_id`),
      );
      return rows.length === 0
        ? null
        : rows.flatMap((row) =>
            row.slack_user_id === null
              ? []
              : [
                  {
                    slackUserId: row.slack_user_id,
                    name: row.name,
                    lastWroteAt: new Date(row.last_wrote_at),
                    opener: row.opener,
                  },
                ],
          );
    },
  };
}
