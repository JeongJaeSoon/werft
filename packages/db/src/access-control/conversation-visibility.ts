import type { ConversationViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { slackInstallations, surfaceBindings } from "../schema.ts";

export const uuidOrNull = (value: string | null) =>
  value !== null && UUID.test(value) ? value.toLowerCase() : null;

// The kind the channel of conversation `conversation` (a conversations row
// or alias) has now, read from every binding of that channel in the
// workspace, whichever agent or install holds it, of those that know a kind
// (a partial or failed one may not): a live private one, a live public one
// whose bot is known to be in the channel, a revoked private one, then any
// public one; null with no binding that knows it.
// Qualified by hand: the outer query may read these tables.
/**
 * The kind a channel conversation's bindings record, null when unknown. The
 * one reading of it: `conversation` is any row with a workspace_id, team_id
 * and channel_id.
 */
export const channelKindOf = (conversation: SQL) =>
  sql`(SELECT pb.surface_kind FROM ${surfaceBindings} pb JOIN ${slackInstallations} pi ON pi.id = pb.installation_id WHERE pb.workspace_id = ${conversation}.workspace_id AND pi.team_id = ${conversation}.team_id AND pb.external_surface_id = ${conversation}.channel_id AND pb.surface_kind IS NOT NULL ORDER BY CASE WHEN pb.surface_kind = 'private_channel' THEN CASE WHEN pb.revoked_at IS NULL THEN 0 ELSE 2 END WHEN pb.revoked_at IS NULL AND pb.membership = 'joined' THEN 1 ELSE 3 END LIMIT 1)`;

/** Ids given with the statement, or a `uuid[]` one of its rows carries. */
export type Ids = readonly string[] | SQL;

export const uuidIn = (column: SQL, ids: Ids): SQL => {
  if ("getSQL" in ids) return sql`${column} = ANY(${ids})`;
  const known = ids.filter((id) => UUID.test(id));
  return known.length === 0
    ? sql`false`
    : sql`${column} IN (${sql.join(
        known.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`;
};

/**
 * The viewer may see the conversation the enclosing query reads as
 * `conversation`: their own DM, a public channel's of an agent they may use,
 * or a private channel's they are in now; a guest's doors are narrower
 * (GuestDoor). The one place the policy's answer becomes a condition, so a
 * list, its counts and its cursor agree, and a session made in the
 * conversation is held to the same door (session-shares.ts).
 */
export function conversationSeenBy(
  viewer: Omit<ConversationViewer, "presentIn" | "guest"> & {
    presentIn: Ids;
    guest?: { publicIn: Ids; dms: boolean };
  },
  conversation: SQL,
): SQL {
  const { guest } = viewer;
  const userId = guest?.dms === false ? null : uuidOrNull(viewer.userId);
  const open = guest
    ? sql` AND ${uuidIn(sql`${conversation}.id`, guest.publicIn)}`
    : sql``;
  return sql`((${conversation}.kind = 'dm'
      AND ${userId === null ? sql`false` : sql`${conversation}.person_user_id = ${userId}::uuid`})
    OR (${conversation}.kind = 'channel' AND (
      ${uuidIn(sql`${conversation}.id`, viewer.presentIn)}
      OR (${uuidIn(sql`${conversation}.agent_id`, viewer.agentIds)}
        AND ${channelKindOf(conversation)} = 'public_channel'${open}))))`;
}

/** The ids of an agent's conversations the viewer may see, as a subquery. */
export const conversationsSeenBy = (of: {
  workspaceId: string;
  agentId: string;
  viewer: ConversationViewer;
}): SQL =>
  sql`(SELECT c.id FROM conversations c
    WHERE c.workspace_id = ${of.workspaceId}::uuid
      AND c.agent_id = ${of.agentId}::uuid
      AND ${conversationSeenBy(of.viewer, sql`c`)})`;
