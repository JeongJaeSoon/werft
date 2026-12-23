import type { ConversationViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { channelKindOf, uuidOrNull } from "./session-shares.ts";

const uuidIn = (column: SQL, ids: readonly string[]): SQL => {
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
 * or a private channel's they are in now. The one place the policy's answer
 * becomes a condition, so a list, its counts and its cursor agree.
 */
export function conversationSeenBy(
  viewer: ConversationViewer,
  conversation: SQL,
): SQL {
  const userId = uuidOrNull(viewer.userId);
  if (userId === null) return sql`false`;
  return sql`((${conversation}.kind = 'dm'
      AND ${conversation}.person_user_id = ${userId}::uuid)
    OR (${conversation}.kind = 'channel' AND (
      ${uuidIn(sql`${conversation}.id`, viewer.presentIn)}
      OR (${uuidIn(sql`${conversation}.agent_id`, viewer.agentIds)}
        AND ${channelKindOf(conversation)} = 'public_channel'))))`;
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
