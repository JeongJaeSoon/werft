import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { threadPersonalSessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The MCP servers an attached session may use its person's own account of:
 * those they last allowed in its thread. Null for a session attached to no
 * thread, whose person holds it on the web or in a direct message.
 */
export async function serversAllowedInThread(
  db: Database,
  sessionId: string,
): Promise<ReadonlySet<string> | null> {
  if (!(await threadAttachedOf(db, sessionId))) return null;
  const rows = rowsOf<{ serverId: string; chosen: string }>(
    await db.execute(sql`
      SELECT DISTINCT ON (a.server_id) a.server_id AS "serverId", a.chosen
      FROM thread_personal_sessions p
      JOIN slack_installations i ON i.id = p.installation_id
      JOIN mcp_account_asks a ON a.agent_id = p.agent_id
        AND a.requester_user_id = p.requester_user_id
        AND a.slack_team_id = i.team_id
        AND a.slack_channel_id = p.channel_id
        AND a.slack_thread_ts = p.thread_ts
        AND a.state = 'chosen'
      WHERE p.session_id = ${sessionId}::uuid
      ORDER BY a.server_id, a.chosen_at DESC`),
  );
  return new Set(
    rows
      .filter(({ chosen }) => chosen === "allow" || chosen === "review")
      .map(({ serverId }) => serverId),
  );
}

/** `WorkerBinding.threadAttached`: made with the session, and never taken back. */
export async function threadAttachedOf(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const rows = await db
    .select({ sessionId: threadPersonalSessions.sessionId })
    .from(threadPersonalSessions)
    .where(eq(threadPersonalSessions.sessionId, sessionId))
    .limit(1);
  return rows.length === 1;
}
