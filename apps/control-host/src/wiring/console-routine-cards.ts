import { readDmTopicQuerySchema } from "@werft-ai/contracts";
import { createPostgresRoutineCardStore, type Database } from "@werft-ai/db";
import {
  createRoutineCardViews,
  type DirectMessageReadService,
  isGuestOf,
  type RoutineCards,
  type SessionService,
  SessionServiceError,
  type SessionStartChannels,
  type TeamTalkService,
} from "@werft-ai/platform";

/** The routine cards of a session, or of a talk with an agent, in the console. */
export const consoleRoutineCards = (deps: {
  db: Database;
  routineCards: Pick<RoutineCards, "press">;
  sessions: Pick<SessionService, "getSession">;
  directMessages: Pick<DirectMessageReadService, "readTopic">;
  teamTalk: Pick<TeamTalkService, "read">;
  startChannels: SessionStartChannels;
  authorization: Parameters<typeof isGuestOf>[0];
}) =>
  createRoutineCardViews({
    isGuest: (caller, agentId) =>
      isGuestOf(deps.authorization, caller, agentId),
    cards: createPostgresRoutineCardStore(deps.db),
    press: deps.routineCards.press,
    async readable(caller, place) {
      if ("sessionId" in place) {
        await deps.sessions.getSession(caller, place.sessionId);
        return;
      }
      const { agentId, topicId } = place;
      try {
        await deps.directMessages.readTopic(
          caller,
          agentId,
          topicId as Parameters<DirectMessageReadService["readTopic"]>[2],
          readDmTopicQuerySchema.parse({}),
        );
      } catch (error) {
        if (!(error instanceof SessionServiceError)) throw error;
        // No talk of their own: it may be the one with the agent's team now.
        const talk = await deps.teamTalk.read(caller, agentId, { limit: 1 });
        if (talk.topic_id !== topicId) throw error;
      }
    },
    async channelNamed(caller, agentId, channelId) {
      const channel = await deps.startChannels.named({
        workspaceId: caller.ownerId,
        agentId,
        channelId,
        viewerUserId: caller.actor?.userId ?? null,
      });
      return channel?.name ? { name: channel.name } : null;
    },
  });
