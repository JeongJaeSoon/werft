// Test fixture only: one agent with many Slack threads, and posts waiting in
// them.
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionLinks, sessions, slackApps } from "../schema.ts";
import { fixtureSessionThread } from "./session-thread.ts";
import { newPartitionedSession } from "./sessions.ts";

/**
 * A session in a Slack thread and `copies` more like it, each with its turn,
 * `sent` posts Slack holds and `waiting` posts still to go, one to a thread.
 * The planner's statistics are fresh, as right after autovacuum's analyze.
 */
export async function manyThreads(
  db: Database,
  count: { copies: number; sent: number; waiting: number },
) {
  const { sessionId } = await newPartitionedSession(db, "many-threads");
  const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  await db.execute(sql`
    WITH copy AS MATERIALIZED (
      SELECT n, gen_random_uuid() AS session_id, gen_random_uuid() AS link_id
      FROM generate_series(1, ${count.copies}::int) n
    ), copied AS (
      INSERT INTO sessions
      SELECT (jsonb_populate_record(NULL::sessions, to_jsonb(s)
        || jsonb_build_object('id', copy.session_id))).*
      FROM sessions s, copy WHERE s.id = ${sessionId}::uuid
    ), asked AS (
      INSERT INTO turns
      SELECT (jsonb_populate_record(NULL::turns, to_jsonb(u)
        || jsonb_build_object('session_id', copy.session_id,
          'id', nextval(pg_get_serial_sequence('turns', 'id'))))).*
      FROM turns u, copy WHERE u.session_id = ${sessionId}::uuid
    )
    INSERT INTO session_links
    SELECT (jsonb_populate_record(NULL::session_links, to_jsonb(l)
      || jsonb_build_object('id', copy.link_id, 'session_id', copy.session_id,
        'thread_id', copy.n || '.000001',
        'surface_ref', 'slack:T1:C1:' || copy.n || '.000001'))).*
    FROM session_links l, copy WHERE l.id = ${linkId}::uuid`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, session_id, session_link_id, kind, channel_id,
      thread_ts, body, dedupe_key, status, slack_ts)
    SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
      l.installation_id, l.session_id, l.id, 'failure_notice', l.channel_id,
      l.thread_id, '{"text":"a line"}', 'many:' || n,
      CASE WHEN n > ${count.sent}::int THEN 'pending' ELSE 'sent' END,
      CASE WHEN n <= ${count.sent}::int THEN '9' || n || '.000001' END
    FROM generate_series(1, ${count.sent + count.waiting}::int) n
    JOIN (SELECT *, row_number() OVER (ORDER BY id) AS place FROM session_links
      WHERE agent_id = (SELECT agent_id FROM session_links WHERE id = ${linkId}::uuid)) l
      ON l.place = 1 + n % ${count.copies + 1}::int
    JOIN slack_apps a ON a.agent_id = l.agent_id
    ORDER BY n`);
  await db.execute(sql`ANALYZE`);
  const [app] = await db
    .select({ appId: slackApps.appId, agentId: slackApps.agentId })
    .from(slackApps)
    .innerJoin(sessionLinks, eq(sessionLinks.agentId, slackApps.agentId))
    .where(eq(sessionLinks.id, linkId));
  if (!app?.appId || !app.agentId) throw new Error("no app");
  return { ...app, appId: app.appId, agentId: app.agentId, workspaceId };
}
