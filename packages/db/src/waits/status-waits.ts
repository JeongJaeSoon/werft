import type { StatusAsk, StatusWait } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { topicIdHidden } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { waitOfSession } from "./wait-ends.ts";

/** What the session or the thread the status is asked in waits for now. */
export async function openWaitsOf(
  db: Database,
  { workspaceId, agentId, sessionId, topicId }: StatusAsk,
): Promise<StatusWait[]> {
  const rows = rowsOf<{
    kind: string;
    repository: string | null;
    pull_request_number: number | null;
    commit_sha: string | null;
    note: string | null;
    session_id: string | null;
    armed_turn_id: string;
    state: string;
    since: string | Date;
    until: string | Date;
  }>(
    await db.execute(sql`
      SELECT w.target_kind AS kind, r.owner || '/' || r.name AS repository,
        w.pull_request_number, w.commit_sha, w.note, w.state,
        w.session_id, w.armed_turn_id,
        w.created_at AS since, w.expires_at AS until
      FROM agent_waits w
      LEFT JOIN catalog_repositories r ON r.id = w.repository_id
      WHERE w.workspace_id = ${workspaceId}::uuid
        AND w.agent_id = ${agentId}::uuid AND w.state <> 'ended'
        AND (${sessionId === null ? sql`false` : waitOfSession(sessionId)}
          OR w.topic_id = ${topicId}::uuid)
        AND (w.topic_id IS NULL OR NOT ${topicIdHidden(sql`w.topic_id`)})
      ORDER BY w.created_at, w.id`),
  );
  return rows.map((row) => {
    // 0: a commit with no pull request.
    const thing = row.pull_request_number
      ? `#${row.pull_request_number}`
      : row.commit_sha && `@${row.commit_sha.slice(0, 12)}`;
    return {
      for: row.kind,
      on: row.repository && thing ? `${row.repository}${thing}` : null,
      note:
        row.note === null
          ? null
          : {
              text: row.note,
              // One or the other (`agent_waits_place_check`).
              by:
                row.session_id === null
                  ? { turnId: row.armed_turn_id }
                  : { sessionId: row.session_id },
            },
      state: row.state,
      since: new Date(row.since),
      until: new Date(row.until),
    };
  });
}
