import { type SQL, sql } from "drizzle-orm";
import {
  channelInside,
  channelReadByMembersOnly,
} from "./slack-channel-left.ts";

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

/** Whether a line everyone in the place reads is known to be read by members alone. */
export const readByMembersAlone = (reader: Reader): SQL<boolean> =>
  sql<boolean>`(coalesce(${reader.judgedKind} = 'member', false)
    AND NOT ${readByOutsider(reader)}
    AND ${channelReadByMembersOnly(reader.installationId, reader.channelId)})`;
