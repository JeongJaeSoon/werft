import {
  SLACK_MEMBER_CACHE_TTL_MS,
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";

/**
 * True when the live binding of the channel is `left` or `gone`: the bot
 * was removed from the private channel, or Slack deleted the channel, so
 * nothing may be sent there, whatever the kind of row (a notice included). `installationId` and `channelId` are column
 * references of the row being judged. A channel that was bound again by a
 * `ready` row has no `left` one, since live bindings of a channel are unique.
 */
export const channelLeft = (installationId: SQL, channelId: SQL) => sql`EXISTS (
  SELECT 1 FROM surface_bindings lb
  WHERE lb.installation_id = ${installationId}
    AND lb.external_surface_id = ${channelId}
    AND lb.status IN ('left', 'gone')
    AND lb.revoked_at IS NULL
)`;

/**
 * Whether outbox row `row`'s post is out of reach, for its redraw: in a
 * channel the bot left. One that went by direct message stands there, and its
 * row's channel is only the one it tells of.
 */
export const postOutOfReach = (row: SQL) =>
  sql`(NOT (${row}.body ? 'by_dm') AND ${channelLeft(sql`${row}.installation_id`, sql`${row}.channel_id`)})`;

/**
 * Only the notice that a channel waits for approval (a `notice` of no
 * session) may go to a channel whose binding waits, or was rejected and has
 * no live binding since. A channel the bot left takes nothing at all, a
 * notice included: the bot is not in it.
 */
export const channelNotWaiting = (row: SQL) => sql`(
  NOT ${channelLeft(sql`${row}.installation_id`, sql`${row}.channel_id`)}
  -- An emergency stop's line, and a publish notice (it only tells; approval
  -- is for answering), go to a waiting channel too, never to one the bot left.
  AND ((${row}.kind = 'notice' AND ${row}.session_id IS NULL)
    OR ${row}.kind IN ('emergency_stop_notice', 'publish_notice') OR NOT EXISTS (
    SELECT 1 FROM surface_bindings b
    WHERE b.installation_id = ${row}.installation_id
      AND b.external_surface_id = ${row}.channel_id
      AND (
        (b.status = 'pending_approval' AND b.revoked_at IS NULL)
        OR (b.status = 'revoked' AND b.approved_at IS NULL
            AND b.surface_kind = 'private_channel')
      )
      AND NOT EXISTS (
        SELECT 1 FROM surface_bindings r
        WHERE r.installation_id = b.installation_id
          AND r.external_surface_id = b.external_surface_id
          AND r.status = 'ready' AND r.revoked_at IS NULL
      )
  ))
)`;

/**
 * True when the workspace alone reads the channel: a DM with the bot, or one
 * still connected and heard not to be shared, nor another organization invited.
 * One no longer connected, or whose sharing was never heard, is not known.
 */
export const channelInside = (
  installationId: SQL,
  channelId: SQL,
) => sql<boolean>`(${channelId} LIKE 'D%' OR coalesce((
  SELECT bool_and(NOT sb.external_shared AND sb.external_shared_at IS NOT NULL)
  FROM surface_bindings sb
  WHERE sb.installation_id = ${installationId}
    AND sb.external_surface_id = ${channelId}
    AND sb.revoked_at IS NULL), false))`;

/**
 * True when everyone who reads the channel is known to be a member of the
 * workspace's company, on words Slack gave lately enough to go by: no list of
 * who is in it (a void empties the list) or a person of no known kind is not
 * that, nor are a list and kinds older than the guest check takes them.
 */
export const channelReadByMembersNow = (
  installationId: SQL,
  channelId: SQL,
) => sql<boolean>`(${channelInside(installationId, channelId)}
  AND EXISTS (
    SELECT 1 FROM slack_channel_member_cache mc
    JOIN slack_people_reads pr ON pr.installation_id = mc.installation_id
    WHERE mc.installation_id = ${installationId}
      AND mc.channel_id = ${channelId}
      AND mc.fetched_at > statement_timestamp()
        - make_interval(secs => ${SLACK_MEMBER_CACHE_TTL_MS / 1000})
      AND pr.read_at > statement_timestamp()
        - make_interval(secs => ${SLACK_PEOPLE_KINDS_MAX_AGE_MS / 1000})
      AND cardinality(mc.member_ids) > 0
      AND NOT EXISTS (
        SELECT 1 FROM unnest(mc.member_ids) AS m (id)
        LEFT JOIN slack_people_kinds k
          ON k.installation_id = mc.installation_id
          AND k.slack_user_id = m.id
        WHERE k.kind IS DISTINCT FROM 'member')))`;

/**
 * True when someone in the channel is known to be a guest or of another
 * organization, on the list and kinds `channelReadByMembersNow` goes by.
 */
export const channelHasOutsiderNow = (
  installationId: SQL,
  channelId: SQL,
) => sql<boolean>`EXISTS (
  SELECT 1 FROM slack_channel_member_cache mc
  JOIN slack_people_reads pr ON pr.installation_id = mc.installation_id
  JOIN slack_people_kinds k ON k.installation_id = mc.installation_id
    AND k.slack_user_id = ANY(mc.member_ids) AND k.kind <> 'member'
  WHERE mc.installation_id = ${installationId}
    AND mc.channel_id = ${channelId}
    AND mc.fetched_at > statement_timestamp()
      - make_interval(secs => ${SLACK_MEMBER_CACHE_TTL_MS / 1000})
    AND pr.read_at > statement_timestamp()
      - make_interval(secs => ${SLACK_PEOPLE_KINDS_MAX_AGE_MS / 1000}))`;
