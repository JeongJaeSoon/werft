import {
  type ConversationId,
  type ConversationTopicId,
  parseSessionId,
} from "@werft-ai/contracts";
import type {
  SessionThreadPlace,
  SessionThreadStore,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversations, memberTeams, sessions } from "../schema.ts";
import { threadLinksOf, wordsStayInside } from "../sessions/index.ts";
import { slackThreadOfSession } from "./ended-slack-thread.ts";

/**
 * The conversation the session the enclosing query reads from `sessions` is a
 * thread of. A team's talk is no session's parent (`threadOfTalk`).
 */
const conversationOfSession: SQL = sql`coalesce(${sessions}.parent_conversation_id,
  (SELECT talk.conversation_id FROM conversation_topics talk
    WHERE talk.session_id = ${sessions}.id
      AND talk.conversation_kind = 'team'))`;

export function createPostgresSessionThreadStore(
  db: Database,
): SessionThreadStore {
  return {
    async placeOf(ownerId, sessionId): Promise<SessionThreadPlace | null> {
      const [place] = await db
        .select({
          conversationId: conversations.id,
          kind: conversations.kind,
          agentId: conversations.agentId,
          topicId: sql<ConversationTopicId | null>`(SELECT own.id
            FROM conversation_topics own
            WHERE own.session_id = ${sessions}.id)`,
          teamId: memberTeams.id,
          teamName: memberTeams.name,
          channelId: conversations.channelId,
          channelName: conversations.channelName,
        })
        .from(sessions)
        .innerJoin(
          conversations,
          sql`${conversations.id} = ${conversationOfSession}`,
        )
        .leftJoin(memberTeams, eq(memberTeams.id, conversations.managingTeamId))
        .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)));
      if (place === undefined) return null;
      const { teamId, teamName, channelId, channelName, ...of } = place;
      return {
        ...of,
        conversationId: of.conversationId as ConversationId,
        team:
          teamId === null || teamName === null
            ? null
            : { id: teamId, name: teamName },
        channel:
          channelId === null ? null : { id: channelId, name: channelName },
      };
    },
    linksOf: (sessionId, viewer) => threadLinksOf(db, sessionId, viewer),
    async handedOf(sessionId) {
      const [handed] = await db
        .select({
          by: sessions.handedByAgentId,
          from: sessions.handedFromSessionId,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (handed === undefined || handed.by === null) return null;
      return {
        giver: handed.from === null ? null : parseSessionId(handed.from),
      };
    },
    async slackThreadOf(sessionId) {
      const thread = await slackThreadOfSession(db, sessionId);
      if (thread === null) return null;
      const { binding_kind: kind, channel_id, stopped } = thread;
      return {
        stopped,
        channelId: kind === "dm" ? null : channel_id,
        shareScope:
          kind === "dm"
            ? "private"
            : kind === "private_channel"
              ? kind
              : undefined,
      };
    },
    async wordsStay(sessionId, scope) {
      const [source] = await db
        .select({ id: sessions.id, staysPrivate: sessions.staysPrivate })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return source !== undefined && wordsStayInside(db, source, scope);
    },
  };
}
