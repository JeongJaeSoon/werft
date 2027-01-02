import {
  TERMINAL_TURN_STATUS_VALUES,
  TURN_EMERGENCY_STOPPED_REASON,
  type UserLocale,
} from "@werft-ai/contracts";
import { type AttachedTurnUnposted, OWN_WORK_TOLD } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { askedPost } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  closedByOlderImage,
  POSTED_AGAIN,
  waitsForSlack,
} from "./attached-outbox-rows.ts";
import { stoppedInChannel } from "./emergency-stop-hold.ts";
import { lostPostStand, ownWorkStand } from "./own-work-stand.ts";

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

const begun = (t: SQL) => sql`coalesce(${t}.asked_sequence, ${t}.sequence)`;

// Turns `t` a Slack message's work last ended in, with no post of it, whose
// person was told of none of them yet: nor of the turn `t` takes up again.
// A function: what it reads of the sessions may still be loading.
const silentTurns = () => sql`
  FROM turns t ${attachment(sql`t.session_id`)}
  LEFT JOIN LATERAL (
    SELECT a.server_id, s.name FROM mcp_account_asks a
    JOIN workspace_mcp_servers s ON s.id = a.server_id
    JOIN turns askt ON askt.session_id = a.session_id
      AND askt.sequence = a.turn_sequence
    WHERE a.slack_channel_id = p.channel_id AND a.slack_thread_ts = p.thread_ts
      AND a.requester_user_id = p.requester_user_id
      AND a.carried_out_at IS NOT NULL
      AND ${askedPost(sql`askt`)} ->> 'ts' = ${askedPost(sql`t`)} ->> 'ts'
    ORDER BY a.carried_out_at DESC LIMIT 1) asked ON true
  WHERE t.ended_at > clock_timestamp() - ${LOOKED_BACK}
    AND ${askedPost(sql`t`)} IS NOT NULL
    AND t.status IN (${sqlLiterals(TERMINAL_TURN_STATUS_VALUES)})
    AND NOT EXISTS (
      SELECT 1 FROM turns again
      WHERE again.session_id = t.session_id AND (again.prepended_turn = t.sequence
        OR (again.sequence > t.sequence
          AND ${begun(sql`again`)} = ${begun(sql`t`)})))
    AND NOT EXISTS (
      SELECT 1 FROM turns w JOIN slack_outbox o ON o.session_id = w.session_id
        AND o.kind = 'thread_post' AND o.sources_turn = w.sequence
      WHERE w.session_id = t.session_id AND ${begun(sql`w`)} = ${begun(sql`t`)})
    AND NOT EXISTS (
      SELECT 1 FROM slack_outbox o
      WHERE o.dedupe_key IN (
        'thread_post_none:' || t.session_id || ':' || t.sequence,
        'thread_post_none:' || t.session_id || ':' || (
          SELECT parked.sequence FROM turn_continuations c
          JOIN turns parked ON parked.id = c.parked_turn_id
          WHERE c.turn_id = t.id)))`;

// Posts `o` that did not get to the thread, or that Slack never confirmed.
const LOST_POSTS = sql`
  FROM slack_outbox o ${attachment(sql`o.session_id`)}
  WHERE o.session_link_id IS NULL AND o.kind IN ('thread_post', 'notice')
    AND o.status IN ('failed', 'uncertain')
    AND o.created_at > now() - ${POSTS_LOOKED_BACK}
    AND o.kind = 'thread_post'
    AND (o.error_code IS NULL
      OR o.error_code NOT IN (${POSTED_AGAIN}, ${TURN_EMERGENCY_STOPPED_REASON}))
    AND ${closedByOlderImage(sql.raw("o"))} IS NOT TRUE
    AND NOT EXISTS (
      SELECT 1 FROM slack_outbox n
      WHERE n.dedupe_key = 'thread_post_end:' || o.id)`;

/**
 * Work of sessions attached to a thread that a person asked for in Slack and
 * that ended with no post of theirs, then posts of such sessions that did not
 * get to the thread, or that Slack never confirmed, then those that wait for
 * Slack to say whether their person is in the channel; each the oldest first,
 * with where it stands (`ownWorkStand`).
 * Not work that waits or goes on, that a person stopped, whose post they
 * refused, or whose place is gone, nor any told of already. Not a post whose
 * message was deleted, one whose text was posted again, one an older image
 * closed that still goes, one an emergency stop ended, or one of a channel
 * under one, which takes no line until it is over.
 */
export async function unpostedAttachedTurns(
  db: Database,
  limit: number,
): Promise<AttachedTurnUnposted[]> {
  const silent = rowsOf<AttachedTurnUnposted>(
    await db.execute(sql`
      SELECT ended.* FROM (
        SELECT ${PLACE}, t.ended_at, t.id, asked.name AS "serverName",
          'thread_post_none:' || t.session_id || ':' || t.sequence AS "dedupeKey",
          ${ownWorkStand(db, {
            session: sql`t.session_id`,
            first: begun(sql`t`),
            serverId: sql`asked.server_id`,
          })} AS stand
        ${silentTurns()}) ended
      WHERE ended.stand IN (${sqlLiterals(OWN_WORK_TOLD)})
      ORDER BY ended.ended_at, ended.id
      LIMIT ${limit}`),
  );
  const lost = rowsOf<AttachedTurnUnposted>(
    await db.execute(sql`
      SELECT ${PLACE}, NULL AS "serverName",
        'thread_post_end:' || o.id AS "dedupeKey",
        ${lostPostStand(sql.raw("o"))} AS stand
      ${LOST_POSTS}
        AND NOT ${stoppedInChannel(sql.raw("o"))}
        AND ${lostPostStand(sql.raw("o"))} IN (${sqlLiterals(OWN_WORK_TOLD)})
      ORDER BY o.created_at, o.id
      LIMIT ${limit}`),
  );
  const checking = rowsOf<AttachedTurnUnposted>(
    await db.execute(sql`
      SELECT ${PLACE}, NULL AS "serverName",
        'thread_post_checking:' || o.id AS "dedupeKey", 'checking' AS stand
      FROM slack_outbox o ${attachment(sql`o.session_id`)}
      WHERE ${waitsForSlack(sql.raw("o"))}
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox n
          WHERE n.dedupe_key = 'thread_post_checking:' || o.id)
        AND NOT ${stoppedInChannel(sql.raw("o"))}
      ORDER BY o.created_at, o.id
      LIMIT ${limit}`),
  );
  return [...silent, ...lost, ...checking].map((row) => ({
    ...row,
    locale: row.locale as UserLocale | null,
  }));
}

/**
 * Has every such turn and post, where `which` says of the attachment `p`, told
 * already: an emergency stop met it first, so its person is never told.
 */
export async function markUnpostedTold(
  tx: Database,
  which: SQL,
): Promise<void> {
  const told = (key: SQL) => sql`gen_random_uuid(), p.workspace_id, p.agent_id,
    sa.id, p.installation_id, 'notice', p.channel_id, p.thread_ts,
    la.external_user_id, p.session_id, '{"text":""}'::jsonb, ${key},
    'failed', ${TURN_EMERGENCY_STOPPED_REASON}`;
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, slack_user_id, session_id,
      body, dedupe_key, status, error_code)
    SELECT ${told(sql`'thread_post_none:' || t.session_id || ':' || t.sequence`)}
    ${silentTurns()} AND ${which}
    UNION ALL
    SELECT ${told(sql`'thread_post_end:' || o.id`)}
    ${LOST_POSTS} AND ${which}
    ON CONFLICT (dedupe_key) DO NOTHING`);
}
