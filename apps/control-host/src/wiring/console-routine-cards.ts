import { readDmTopicQuerySchema } from "@werft-ai/contracts";
import { createPostgresRoutineCardStore, type Database } from "@werft-ai/db";
import {
  createRoutineCardViews,
  type DirectMessageReadService,
  isGuestOf,
  type RoutineCards,
  type SessionService,
  type SessionStartChannels,
} from "@werft-ai/platform";
import { wireCompanyMasking } from "./masking-rules.ts";

/** A session's or a person's own conversation's routine cards, in the console. */
export const consoleRoutineCards = (deps: {
  db: Database;
  routineCards: Pick<RoutineCards, "press">;
  sessions: Pick<SessionService, "getSession">;
  directMessages: Pick<DirectMessageReadService, "readTopic">;
  startChannels: SessionStartChannels;
  authorization: Parameters<typeof isGuestOf>[0];
}) =>
  createRoutineCardViews({
    isGuest: (caller, agentId) =>
      isGuestOf(deps.authorization, caller, agentId),
    cards: createPostgresRoutineCardStore(deps.db),
    checked: wireCompanyMasking(deps.db).checked,
    press: deps.routineCards.press,
    async readable(caller, place) {
      await ("sessionId" in place
        ? deps.sessions.getSession(caller, place.sessionId)
        : deps.directMessages.readTopic(
            caller,
            place.agentId,
            place.topicId as Parameters<
              DirectMessageReadService["readTopic"]
            >[2],
            readDmTopicQuerySchema.parse({}),
          ));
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
