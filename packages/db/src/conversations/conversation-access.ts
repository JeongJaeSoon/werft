import type { ConversationId, ConversationKind } from "@werft-ai/contracts";
import type {
  ChannelMemberCheckable,
  ChannelMemberStore,
  ConversationAccess,
  ConversationListening,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { channelKindOf, teamTalkOpen } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What a conversation decision reads, from the rows that own each part, read
 * again for every decision. A channel's listening is its binding's, the newest
 * of the agent's for that channel; its kind is read as every list reads it.
 */
export function createPostgresConversationAccess(
  db: Database,
  deps: {
    members: Pick<ChannelMemberStore, "subject">;
    channelMembers: Pick<ChannelMemberCheckable, "isMember">;
  },
): ConversationAccess {
  const placeRow = async (workspaceId: string, id: ConversationId) => {
    const [row] = rowsOf<{
      agent_id: string;
      kind: ConversationKind;
      team_open: boolean;
      channel_id: string | null;
      person_user_id: string | null;
      channel_state: string;
      channel_kind: string | null;
      listen: ConversationListening | null;
    }>(
      await db.execute(sql`
        SELECT c.agent_id, c.kind, c.channel_id, c.person_user_id,
          ${teamTalkOpen(sql`c`)} AS team_open,
          c.channel_state, ${channelKindOf(sql`c`)} AS channel_kind, b.listen
        FROM conversations c
        LEFT JOIN LATERAL (
          SELECT sb.listen FROM surface_bindings sb
          JOIN slack_installations i ON i.id = sb.installation_id
          WHERE sb.agent_id = c.agent_id AND sb.surface = 'slack'
            AND sb.external_surface_id = c.channel_id
            AND i.team_id = c.team_id
          ORDER BY sb.created_at DESC LIMIT 1) b ON c.kind = 'channel'
        WHERE c.id = ${id}::uuid AND c.workspace_id = ${workspaceId}::uuid`),
    );
    return row;
  };
  // The channels of the agents' conversations whose kind (`k.kind`) `wanted`
  // takes.
  const places = async (
    workspaceId: string,
    agentIds: readonly string[],
    wanted: SQL,
  ): ReturnType<ConversationAccess["privatePlaces"]> => {
    if (agentIds.length === 0) return [];
    const rows = rowsOf<{
      conversation_id: string;
      agent_id: string;
      channel_id: string;
      kind_known: boolean;
    }>(
      await db.execute(sql`
        SELECT c.id AS conversation_id, c.agent_id, c.channel_id,
          k.kind IS NOT NULL AS kind_known
        FROM conversations c
        CROSS JOIN LATERAL (SELECT ${channelKindOf(sql`c`)} AS kind) k
        WHERE c.workspace_id = ${workspaceId}::uuid
          AND c.agent_id IN (${sql.join(
            agentIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
          AND c.kind = 'channel' AND c.channel_id IS NOT NULL
          AND ${wanted}
        ORDER BY c.id`),
    );
    return rows.map((row) => ({
      conversationId: row.conversation_id,
      agentId: row.agent_id,
      channelId: row.channel_id,
      ...(row.kind_known ? {} : { kindUnknown: true as const }),
    }));
  };
  return {
    async placeOf(workspaceId, conversationId) {
      const row = await placeRow(workspaceId, conversationId);
      if (row === undefined) return null;
      if (row.kind === "dm") {
        return row.person_user_id === null
          ? null
          : {
              agentId: row.agent_id,
              kind: "dm",
              personUserId: row.person_user_id,
            };
      }
      if (row.kind === "team") {
        return { agentId: row.agent_id, kind: "team", open: row.team_open };
      }
      if (row.channel_id === null) return null;
      return {
        agentId: row.agent_id,
        kind: "channel",
        channelId: row.channel_id,
        // No binding read is no proof it is open: its door stays shut.
        private: row.channel_kind !== "public_channel",
      };
    },
    privatePlaces: (workspaceId, agentIds) =>
      places(
        workspaceId,
        agentIds,
        sql`k.kind IS DISTINCT FROM 'public_channel'`,
      ),
    publicPlaces: (workspaceId, agentIds) =>
      places(workspaceId, agentIds, sql`k.kind = 'public_channel'`),
    async slackLinked(workspaceId, agentId, userId) {
      return (
        (await deps.members.subject({ workspaceId, agentId, userId })) !== null
      );
    },
    isMember: (input) => deps.channelMembers.isMember(input),
    async archived(workspaceId, conversationId) {
      const row = await placeRow(workspaceId, conversationId);
      return row === undefined || row.channel_state !== "active";
    },
    async listening(workspaceId, conversationId) {
      return (await placeRow(workspaceId, conversationId))?.listen ?? "off";
    },
  };
}
