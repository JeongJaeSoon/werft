import { sourceSetOf, storedSourceSet, turnSources } from "@werft-ai/platform";
import type { SessionSourceParticipation } from "../sessions/index.ts";
import { answerPostDeleted, nameAnswerPosts } from "./answer-posts.ts";
import {
  directSourceDeletedAt,
  directSourceEditedSince,
  firstTurnDeletedAt,
  lockedDeletedSource,
  servedTitle,
  sessionHoldsSource,
  titleDeletedAt,
} from "./deleted-sources.ts";
import { directSourceHidden } from "./hidden-conversations.ts";
import { inputTexts } from "./input-texts.ts";
import { followUpsToldWith } from "./stopped-follow-ups.ts";
import { newTurnSources } from "./turn-sources.ts";

/**
 * The conversations' part in a session's sources: the deleted-source marks,
 * the inputs a turn came from, and what a carried-on turn inherits.
 */
export const conversationSessionSourceParticipation: SessionSourceParticipation =
  {
    directSourceDeletedAt,
    directSourceHidden,
    firstTurnDeletedAt,
    titleDeletedAt,
    servedTitle,
    sessionHoldsSource,
    lockedDeletedSource,
    directSourceEditedSince,
    answerPostDeleted,
    nameAnswerPosts,
    continuedSources(tx, sessionId) {
      return newTurnSources(tx, { sessionId, slackMessage: null });
    },
    alsoInheriting(sources, others) {
      const { direct, ...earlier } = sourceSetOf(sources);
      return storedSourceSet(
        turnSources({
          direct,
          earlier: [{ ...earlier, direct: [] }, ...others.map(sourceSetOf)],
        }),
      );
    },
    async inputReadable(tx, sources) {
      // A web input, kept by its id rather than at a Slack message.
      const web = sourceSetOf(sources).direct.flatMap((key) =>
        key.place === null && key.inputId !== null ? [key.inputId] : [],
      );
      if (web.length === 0) return true;
      const texts = await inputTexts(tx, web);
      return web.every((id) => texts.has(id));
    },
    remindersToldWith: followUpsToldWith,
  };
