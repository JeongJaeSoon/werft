import type { UserLocale } from "@werft-ai/contracts";
import {
  type AttachedTurnUnposted,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** Read by the turns' end index, so a pass never reads all there ever were. */
const LOOKED_BACK = sql.raw("interval '1 hour'");

/**
 * Turns of sessions attached to a thread that a person asked for in Slack
 * and that ended with nothing of theirs on its way to the thread, the oldest
 * first. Not one its person stopped, one they refused a post of or were told
 * a post of was held back, one another turn takes up again, or one told of
 * already. One that failed is given a minute to be taken up again.
 */
export async function unpostedAttachedTurns(
  db: Database,
  limit: number,
): Promise<AttachedTurnUnposted[]> {
  return rowsOf<Omit<AttachedTurnUnposted, "locale"> & { locale: string }>(
    await db.execute(sql`
      SELECT p.session_id AS "sessionId", t.sequence AS turn,
        p.workspace_id AS "workspaceId", p.agent_id AS "agentId",
        sa.id AS "slackAppId", p.installation_id AS "installationId",
        p.channel_id AS "channelId", p.thread_ts AS "threadTs",
        la.external_user_id AS "requesterSlackUserId", u.locale
      FROM turns t
      JOIN thread_personal_sessions p ON p.session_id = t.session_id
      JOIN slack_installations i ON i.id = p.installation_id
        AND i.status <> 'revoked'
      JOIN slack_apps sa ON sa.app_id = i.app_id
      JOIN users u ON u.id = p.requester_user_id
      JOIN linked_accounts la ON la.workspace_id = p.workspace_id
        AND la.user_id = p.requester_user_id AND la.provider = 'slack'
        AND la.external_tenant = i.team_id AND la.status = 'active'
      WHERE t.ended_at > clock_timestamp() - ${LOOKED_BACK}
        AND t.slack_message IS NOT NULL
        AND (t.status = 'completed' OR (
          t.status IN ('failed', 'outcome_unknown')
          AND t.ended_at < clock_timestamp() - interval '1 minute'))
        AND NOT EXISTS (
          SELECT 1 FROM turns again
          WHERE again.session_id = t.session_id
            AND again.prepended_turn = t.sequence)
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox o
          WHERE o.session_id = t.session_id
            AND ((o.kind = 'thread_post' AND o.sources_turn = t.sequence
                AND o.status <> 'failed')
              OR o.dedupe_key = 'thread_post_none:' || t.session_id || ':' || t.sequence
              OR (starts_with(o.dedupe_key, 'thread_post_unreviewed:' || t.session_id || ':')
                AND split_part(o.dedupe_key, ':', 4) = t.sequence::text)))
        AND NOT EXISTS (
          SELECT 1 FROM pending_requests r
          WHERE r.session_id = t.session_id AND r.turn_id = t.id
            AND r.kind = 'permission'
            AND r.payload ->> 'tool' = ${THREAD_POST_REQUEST_TOOL}
            AND r.answer ->> 'decision' = 'deny')
      ORDER BY t.ended_at, t.id
      LIMIT ${limit}`),
  ).map((row) => ({ ...row, locale: row.locale as UserLocale | null }));
}
