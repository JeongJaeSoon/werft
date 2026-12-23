import { type SQL, sql } from "drizzle-orm";

type Reader = {
  installationId: SQL;
  channelId: SQL;
  /** The Slack user the line is for. */
  slackUserId: SQL;
  /** The kind that user's turn was judged on; null where it kept none. */
  judgedKind: SQL;
};

/** Whether the place or the person a line is for is not of the workspace alone. */
export const readByOutsider = ({
  installationId,
  channelId,
  slackUserId,
  judgedKind,
}: Reader): SQL<boolean> => sql<boolean>`(
  EXISTS (SELECT 1 FROM surface_bindings b
    WHERE b.installation_id = ${installationId}
      AND b.external_surface_id = ${channelId}
      AND b.external_shared)
  OR EXISTS (SELECT 1 FROM slack_people_kinds k
    WHERE k.installation_id = ${installationId}
      AND k.slack_user_id = ${slackUserId}
      AND k.kind <> 'member')
  -- The kind the turn was judged on: a guest may have no row yet.
  OR coalesce(${judgedKind}, 'member') <> 'member')`;

/**
 * Whether a line everyone in the place reads is known to be read by members
 * alone. In a channel a sharing never heard, no list of who is in it (a void
 * empties the list) or a person of no kind is not that.
 */
export const readByMembersAlone = (reader: Reader): SQL<boolean> => {
  const { installationId, channelId, judgedKind } = reader;
  return sql<boolean>`(coalesce(${judgedKind} = 'member', false)
    AND NOT ${readByOutsider(reader)}
    AND (left(${channelId}, 1) = 'D' OR (EXISTS (
        SELECT 1 FROM surface_bindings b
        WHERE b.installation_id = ${installationId}
          AND b.external_surface_id = ${channelId}
          AND b.revoked_at IS NULL
          AND b.external_shared_at IS NOT NULL)
      AND EXISTS (SELECT 1 FROM slack_channel_member_cache mc
        WHERE mc.installation_id = ${installationId}
          AND mc.channel_id = ${channelId}
          AND cardinality(mc.member_ids) > 0
          AND NOT EXISTS (
            SELECT 1 FROM unnest(mc.member_ids) AS m (id)
            LEFT JOIN slack_people_kinds k
              ON k.installation_id = mc.installation_id
              AND k.slack_user_id = m.id
            WHERE k.kind IS DISTINCT FROM 'member')))))`;
};
