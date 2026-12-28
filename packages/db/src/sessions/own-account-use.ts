import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { receipts, sessions, workspaceMcpConnections } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { shareScopeOf } from "./session-projections.ts";
import { wordsFrom } from "./words-from.ts";

/** Someone a receipt does not name: no person's id equals it. */
const UNNAMED = "";

/**
 * The people whose own MCP accounts calls of the session went out with, and
 * of the sessions whose words it holds, each up to when they were taken. A
 * call's receipt is committed before the call goes out, so whatever a turn
 * holds of what one brought back, its receipt is here already.
 */
export async function ownAccountsUsedIn(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  // receipts has no index on its session; the owner's, over the session's
  // time, keeps the read to those rows.
  const rows = rowsOf<{ user_id: string }>(
    await db.execute(sql`
      WITH RECURSIVE ran(id, owner_id, since, until) AS (
        SELECT s.id, s.owner_id, s.created_at, 'infinity'::timestamptz
        FROM ${sessions} s WHERE s.id = ${sessionId}::uuid
        UNION ALL
        SELECT s.id, s.owner_id, s.created_at, ran.since
        FROM ran JOIN ${wordsFrom} w ON w.session_id = ran.id
        JOIN ${sessions} s ON s.id = w.source_id
        WHERE s.owner_id = ran.owner_id
      )
      SELECT DISTINCT
        coalesce(lower(r.result ->> 'connection_user_id'), ${UNNAMED}) AS user_id
      FROM ran JOIN ${receipts} r ON r.owner_id = ran.owner_id
        AND r.created_at >= ran.since AND r.created_at <= ran.until
        AND r.operation = 'call_mcp' AND r.status = 'accepted'
        AND r.target_ref ->> 'session_id' = ran.id::text
        AND r.result ->> 'connection_owner' = 'user'`),
  );
  return rows.map((row) => row.user_id);
}

/**
 * Whether the person who started the session has an MCP account of their own
 * connected, which it may use; null for a session others are shown too.
 */
export async function ownAccountOf(
  db: Database,
  sessionId: string,
): Promise<{ connected: boolean } | null> {
  const [row] = await db
    .select({
      connected: sql<boolean>`EXISTS (
        SELECT 1 FROM ${workspaceMcpConnections} c
        WHERE c.subject = 'user:' || ${sessions.createdByUserId}::text)`,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        sql`${shareScopeOf("sessions")} = 'private'`,
      ),
    );
  return row ?? null;
}
