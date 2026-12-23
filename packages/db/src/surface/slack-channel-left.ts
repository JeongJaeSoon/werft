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
 * still connected and not seen shared. One no longer connected is not known.
 */
export const channelInside = (
  installationId: SQL,
  channelId: SQL,
) => sql<boolean>`(${channelId} LIKE 'D%' OR coalesce((
  SELECT bool_and(NOT sb.external_shared) FROM surface_bindings sb
  WHERE sb.installation_id = ${installationId}
    AND sb.external_surface_id = ${channelId}
    AND sb.revoked_at IS NULL), false))`;

/** True when the channel was last seen shared with another organization. */
export const channelShared = (
  installationId: SQL,
  channelId: SQL,
) => sql<boolean>`EXISTS (
  SELECT 1 FROM surface_bindings sb
  WHERE sb.installation_id = ${installationId}
    AND sb.external_surface_id = ${channelId}
    AND sb.external_shared
    AND sb.revoked_at IS NULL
)`;
