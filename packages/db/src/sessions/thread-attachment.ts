import { ownAccountAllowed } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The MCP servers an attached session may use its person's own account of:
 * those they last allowed in its thread, or in the session it does their work
 * for. Null for a session attached to neither, whose person holds it on the
 * web or in a direct message.
 */
export async function serversAllowedInThread(
  db: Database,
  sessionId: string,
): Promise<ReadonlySet<string> | null> {
  if (!(await threadAttachedOf(db, sessionId))) return null;
  const rows = rowsOf<{ serverId: string; chosen: string }>(
    await db.execute(sql`
      SELECT DISTINCT ON (a.server_id) a.server_id AS "serverId", a.chosen
      FROM (
        SELECT a.server_id, a.chosen, a.chosen_at
        FROM thread_personal_sessions p
        JOIN slack_installations i ON i.id = p.installation_id
        JOIN mcp_account_asks a ON a.agent_id = p.agent_id
          AND a.requester_user_id = p.requester_user_id
          AND a.slack_team_id = i.team_id
          AND a.slack_channel_id = p.channel_id
          AND a.slack_thread_ts = p.thread_ts
          AND a.state = 'chosen'
        WHERE p.session_id = ${sessionId}::uuid
        UNION ALL
        SELECT a.server_id, a.chosen, a.chosen_at
        FROM session_own_work w
        JOIN mcp_account_asks a ON a.session_id = w.of_session_id
          AND a.requester_user_id = w.requester_user_id
          AND a.slack_channel_id IS NULL AND a.state = 'chosen'
        WHERE w.session_id = ${sessionId}::uuid) a
      ORDER BY a.server_id, a.chosen_at DESC`),
  );
  return new Set(
    rows
      .filter(({ chosen }) => ownAccountAllowed(chosen))
      .map(({ serverId }) => serverId),
  );
}

/** `WorkerBinding.threadAttached`: made with the session, and never taken back. */
export async function threadAttachedOf(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ attached: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM thread_personal_sessions p
        WHERE p.session_id = ${sessionId}::uuid)
        OR EXISTS (SELECT 1 FROM session_own_work w
          WHERE w.session_id = ${sessionId}::uuid) AS attached`),
  );
  return row?.attached === true;
}
