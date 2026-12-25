import {
  isSessionProgressWait,
  type SessionProgress,
  slackMessageUrl,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { directSourceDeletedAt } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { expression, sessionNeedsInput } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { answererOf, outsideWaitMark, personAt } from "./progress-due.ts";

const session = expression(sql`session_links.session_id`);
const link = expression(sql`session_links.id`);

/**
 * What the session's agent last said it is doing, whom the work waits on and
 * where its progress message is; null when it said nothing, or said it in a
 * turn whose message was deleted since.
 */
export async function sessionProgressOf(
  db: Database,
  sessionId: string,
): Promise<SessionProgress | null> {
  const [said] = rowsOf<{ now: string | null; updated_at: string | Date }>(
    await db.execute(sql`
      SELECT coalesce(pn.now, pn.plan) AS now, pn.updated_at
      FROM session_progress_notes pn
      JOIN sessions s ON s.id = pn.session_id
      LEFT JOIN turns nt ON nt.session_id = pn.session_id
        AND nt.sequence = pn.turn_sequence
      WHERE pn.session_id = ${sessionId}::uuid AND s.source_deleted_at IS NULL
        AND ${directSourceDeletedAt(sql`nt.sources`, sql`s.workspace_id`)} IS NULL`),
  );
  if (said?.now == null) return null;
  const [place] = rowsOf<{
    mark: string | null;
    workspace_id: string;
    team_id: string;
    channel_id: string | null;
    thread_ts: string | null;
    ts: string | null;
  }>(
    await db.execute(sql`
      SELECT session_links.workspace_id, i.team_id, up.channel_id, up.thread_ts,
        up.slack_ts AS ts,
        coalesce(
          CASE WHEN ${sessionNeedsInput(db)}
            THEN (${answererOf(db, link, session)}) END,
          (SELECT substring(w.mark FROM ':(pr_review.*)$')
           FROM (SELECT ${outsideWaitMark(link, session)} AS mark) w)) AS mark
      FROM session_links
      JOIN sessions ON sessions.id = session_links.session_id
      JOIN slack_installations i ON i.id = session_links.installation_id
      LEFT JOIN LATERAL (
        SELECT p.channel_id, p.thread_ts, p.slack_ts FROM slack_outbox p
        WHERE p.installation_id = session_links.installation_id
          AND p.progress_key = 'progress:' || session_links.id
          AND p.status = 'sent'
        ORDER BY p.seq DESC LIMIT 1) up ON true
      WHERE session_links.session_id = ${sessionId}::uuid
        AND session_links.revoked_at IS NULL
      ORDER BY session_links.created_at DESC LIMIT 1`),
  );
  const [kind, slackUserId] = place?.mark?.split(":") ?? [];
  const [person] =
    place !== undefined && slackUserId !== undefined
      ? rowsOf<{ name: string | null }>(
          await db.execute(
            personAt({
              workspaceId: place.workspace_id,
              teamId: place.team_id,
              slackUserId,
            }),
          ),
        )
      : [];
  return {
    now: said.now,
    updated_at: new Date(said.updated_at).toISOString(),
    waits_for: isSessionProgressWait(kind) ? kind : null,
    waits_on_name: person?.name ?? null,
    slack_url:
      place?.channel_id && place.ts
        ? slackMessageUrl(
            place.channel_id,
            place.ts,
            place.thread_ts || undefined,
          )
        : null,
  };
}
