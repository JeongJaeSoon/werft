import { type SQL, sql } from "drizzle-orm";
import { channelInside } from "./slack-channel-left.ts";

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
  -- A channel not heard to be internal is one others may read.
  NOT ${channelInside(installationId, channelId)}
  OR EXISTS (SELECT 1 FROM slack_people_kinds k
    WHERE k.installation_id = ${installationId}
      AND k.slack_user_id = ${slackUserId}
      AND k.kind <> 'member')
  -- The kind the turn was judged on: a guest may have no row yet.
  OR coalesce(${judgedKind}, 'member') <> 'member')`;

/**
 * Whether a line for members alone may be written for the place and person: a
 * known member, in a place of the workspace's own. Who is in a channel is
 * asked as the line is sent, so there it goes in the row's `for_members`.
 */
export const forMemberInside = (reader: Reader): SQL<boolean> =>
  sql<boolean>`(coalesce(${reader.judgedKind} = 'member', false)
    AND NOT ${readByOutsider(reader)})`;
