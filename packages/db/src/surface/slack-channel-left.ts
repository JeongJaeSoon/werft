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
