import type { UserLocale } from "@werft-ai/contracts";
import type { SurfaceLateStart } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionLinks } from "../schema.ts";
import { expression, lateStarts, stillToStart } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { keepsProgressMessage, reportsTurns } from "./link-posting.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";

/** How long a person's request waits to start before its thread hears of it. */
export const START_LATE_MS = 60_000;

/** The line's dedupe key, and the progress key its removal finds it by. */
const lineKey = sql`'start_late:' || session_links.id || ':' || ls.turn`;

const workLocale = sessionNoticeLocale(
  expression(sql`"session_links"."session_id"`),
  sql`${sessionLinks.createdBy}`,
);

type Row = {
  session_link_id: string;
  session_id: string;
  workspace_id: string;
  agent_id: string;
  slack_app_id: string;
  installation_id: string;
  channel_id: string;
  thread_ts: string;
  locale: UserLocale | null;
  line_key: string;
};

const lateStartOf = (row: Row, over: boolean): SurfaceLateStart => ({
  sessionLinkId: row.session_link_id,
  sessionId: row.session_id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  slackAppId: row.slack_app_id,
  installationId: row.installation_id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  locale: row.locale,
  lineKey: row.line_key,
  over,
});

/** `SurfaceOutboxStore.lateStarts`. */
export async function lateStartsDue(
  db: Database,
  limit: number,
): Promise<SurfaceLateStart[]> {
  const late = rowsOf<Row>(
    await db.execute(sql`
      SELECT session_links.id AS session_link_id, session_links.session_id,
        session_links.workspace_id, session_links.agent_id,
        a.id AS slack_app_id, session_links.installation_id,
        session_links.channel_id, session_links.thread_id AS thread_ts,
        ${workLocale} AS locale, ${lineKey} AS line_key
      FROM (${lateStarts(START_LATE_MS)}) ls
      JOIN session_links ON session_links.session_id = ls.session_id
      JOIN slack_installations i ON i.id = session_links.installation_id
      JOIN slack_apps a ON a.app_id = i.app_id
      WHERE session_links.revoked_at IS NULL
        AND session_links.closed_at IS NULL
        AND NOT session_links.muted
        AND i.status <> 'revoked'
        AND ${reportsTurns(sql.raw('"session_links"'))}
        -- A thread with a progress message is told there (progressDue).
        AND NOT ${keepsProgressMessage(sql.raw('"session_links"'))}
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox o WHERE o.dedupe_key = ${lineKey})
      ORDER BY session_links.id
      LIMIT ${limit}`),
  );
  const over = rowsOf<Row>(
    await db.execute(sql`
      SELECT o.session_link_id, o.session_id, o.workspace_id, o.agent_id,
        o.slack_app_id, o.installation_id, o.channel_id, o.thread_ts,
        o.body ->> 'locale' AS locale, o.dedupe_key AS line_key
      FROM slack_outbox o
      WHERE o.kind = 'progress' AND starts_with(o.progress_key, 'start_late:')
        AND o.dedupe_key = o.progress_key
        AND o.status IN ('pending', 'sending', 'sent')
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox gone
          WHERE gone.installation_id = o.installation_id
            AND gone.progress_key = o.progress_key AND gone.id <> o.id)
        AND NOT ${stillToStart(
          expression(sql`o.session_id`),
          expression(sql`split_part(o.dedupe_key, ':', 3)::int`),
        )}
      ORDER BY o.seq
      LIMIT ${limit}`),
  );
  return [
    ...late.map((row) => lateStartOf(row, false)),
    ...over.map((row) => lateStartOf(row, true)),
  ];
}
