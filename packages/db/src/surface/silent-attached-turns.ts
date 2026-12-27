import type { UserLocale } from "@werft-ai/contracts";
import {
  type AttachedTurnUnposted,
  OUTSIDERS_PRESENT_CODE,
  POST_UNREVIEWED_CODE,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  closedByOlderImage,
  mayBeInSlack,
  POSTED_AGAIN,
} from "./attached-outbox-rows.ts";
import { stopCovers } from "./emergency-stop-hold.ts";

/** Read by the turns' end index, so a pass never reads all there ever were. */
const LOOKED_BACK = sql.raw("interval '1 hour'");
/** By the attached rows' end index: a post may wait long before it ends. */
const POSTS_LOOKED_BACK = sql.raw("interval '7 days'");

const PLACE = sql`p.session_id AS "sessionId",
  p.workspace_id AS "workspaceId", p.agent_id AS "agentId",
  sa.id AS "slackAppId", p.installation_id AS "installationId",
  p.channel_id AS "channelId", p.thread_ts AS "threadTs",
  la.external_user_id AS "requesterSlackUserId", u.locale`;

// The attachment `p` of `sessionId`, and its requester's account there.
const attachment = (sessionId: SQL) => sql`
  JOIN thread_personal_sessions p ON p.session_id = ${sessionId}
  JOIN slack_installations i ON i.id = p.installation_id
    AND i.status <> 'revoked'
  JOIN slack_apps sa ON sa.app_id = i.app_id
  JOIN users u ON u.id = p.requester_user_id
  JOIN linked_accounts la ON la.workspace_id = p.workspace_id
    AND la.user_id = p.requester_user_id AND la.provider = 'slack'
    AND la.external_tenant = i.team_id AND la.status = 'active'`;

/**
 * Turns of sessions attached to a thread that a person asked for in Slack
 * and that ended with no post of theirs, then posts of such sessions that did
 * not get to the thread, or that Slack never confirmed; each the oldest first.
 * Not a turn its person stopped, one they refused a post of or were told a
 * post of was held back, one another turn takes up again, or one told of
 * already. One that failed is given a minute to be taken up again. Not a post
 * whose message was deleted, one whose text was posted again, one an older
 * image closed that still goes, or one of a channel under an emergency stop,
 * which takes no line until it is over.
 */
export async function unpostedAttachedTurns(
  db: Database,
  limit: number,
): Promise<AttachedTurnUnposted[]> {
  const silent = rowsOf<AttachedTurnUnposted>(
    await db.execute(sql`
      SELECT ${PLACE}, t.sequence AS turn
      FROM turns t ${attachment(sql`t.session_id`)}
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
            AND ((o.kind = 'thread_post' AND o.sources_turn = t.sequence)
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
  );
  const lost = rowsOf<AttachedTurnUnposted>(
    await db.execute(sql`
      SELECT ${PLACE}, o.sources_turn AS turn,
        json_build_object('id', o.id, 'end', CASE
          WHEN ${mayBeInSlack(sql.raw("o"))} THEN 'unconfirmed'
          WHEN o.error_code IN (${POST_UNREVIEWED_CODE}, ${OUTSIDERS_PRESENT_CODE}) THEN 'unreviewed'
          ELSE 'failed' END) AS post
      FROM slack_outbox o ${attachment(sql`o.session_id`)}
      WHERE o.session_link_id IS NULL AND o.kind IN ('thread_post', 'notice')
        AND o.status IN ('failed', 'uncertain')
        AND o.created_at > now() - ${POSTS_LOOKED_BACK}
        AND o.kind = 'thread_post'
        AND o.error_code IS DISTINCT FROM ${POSTED_AGAIN}
        AND ${closedByOlderImage(sql.raw("o"))} IS NOT TRUE
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox n
          WHERE n.dedupe_key = 'thread_post_end:' || o.id)
        AND NOT EXISTS (
          SELECT 1 FROM surface_bindings b
          JOIN slack_installations bi ON bi.id = b.installation_id
          WHERE ${stopCovers(sql.raw("o"))} AND b.emergency_stopped_at IS NOT NULL)
      ORDER BY o.created_at, o.id
      LIMIT ${limit}`),
  );
  return [...silent, ...lost].map((row) => ({
    ...row,
    locale: row.locale as UserLocale | null,
  }));
}
