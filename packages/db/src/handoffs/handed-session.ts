import { type HandoffId, INT4_MAX, type SessionId } from "@werft-ai/contracts";
import { type HandoffReturnRef, textAuthorsOf } from "@werft-ai/platform";
import type {
  HandedInput,
  HandedSessionParticipation,
  WordsOf,
} from "../sessions/index.ts";
import {
  type SendingParts,
  takeDraft,
  takeDraftReturn,
} from "./assistant-drafts.ts";
import {
  type AnswersNotForAll,
  markTold,
  type UntoldReturn,
  untoldReturns,
  writtenIn,
} from "./handoff-returns.ts";
import {
  askerOf,
  type HandoffRow,
  lockHandoff,
  markTaken,
  moveHandoff,
  onceEachAuthor,
  readInSession,
  untakenMessage,
} from "./handoff-rows.ts";
import { toldToTurn } from "./handoff-wakes.ts";

/** Where the giver of a handoff writes to its receiver from. */
const ofGiver = ({ giverSessionId, giverTurnId }: HandoffRow): WordsOf => ({
  sessions: giverSessionId === null ? [] : [giverSessionId],
  turns: giverTurnId === null ? [] : [giverTurnId],
});

/** What came back as the input of the giver's that takes it; null for nothing. */
function wordsBack(back: readonly UntoldReturn[]): HandedInput | null {
  const [first] = back;
  if (first === undefined) return null;
  return {
    wordsOf: writtenIn(back),
    requesterAuth: askerOf(first.handoff).auth,
    viaAgentIds: [
      ...new Set(back.map(({ handoff }) => handoff.receiverAgentId)),
    ],
    textAuthors: onceEachAuthor(
      back.flatMap(({ word }) => textAuthorsOf(word?.textAuthors ?? null)),
    ),
  };
}

/**
 * What a handoff answers the acceptance of its sessions' inputs: the input
 * and the handoff's move commit together, so a session is opened, and an
 * answer or what came back taken, once.
 */
export const handedSessionsWith = ({
  answersNotForAll,
  ...sending
}: SendingParts & {
  answersNotForAll: AnswersNotForAll;
}): HandedSessionParticipation => ({
  draft: (tx, input) => takeDraft(tx, sending, input),
  draftEnded: takeDraftReturn,

  async take(tx, { workspaceId, handoffId }) {
    const id = handoffId as HandoffId;
    const handoff = await lockHandoff(tx, { id });
    if (handoff?.workspaceId !== workspaceId || handoff.state !== "opening") {
      return null;
    }
    const request = await untakenMessage(tx, id, "request");
    if (request?.body == null) return null;
    return {
      wordsOf: ofGiver(handoff),
      requesterAuth: askerOf(handoff).auth,
      viaAgentIds: [handoff.giverAgentId],
      textAuthors: textAuthorsOf(request.textAuthors),
      byAgentId: handoff.giverAgentId,
      fromSessionId: handoff.giverSessionId,
    };
  },

  async opened(tx, { handoffId, sessionId }) {
    const id = handoffId as HandoffId;
    const handoff = await lockHandoff(tx, { id });
    const request = await untakenMessage(tx, id, "request");
    if (handoff === null || request === null) {
      throw new Error(`handoff ${id} was opened without being taken`);
    }
    await moveHandoff(tx, handoff, {
      state: "working",
      receiverSessionId: sessionId as SessionId,
    });
    await markTaken(tx, request);
  },

  async answered(tx, { sessionId, messageId }) {
    const handoff = await lockHandoff(tx, {
      receiverSessionId: sessionId as SessionId,
    });
    if (handoff?.state !== "asking" && handoff?.state !== "held") return null;
    const answer = await untakenMessage(tx, handoff.id, "answer");
    if (answer?.id !== messageId || answer.body === null) return null;
    return {
      wordsOf: ofGiver(handoff),
      requesterAuth: askerOf(handoff).auth,
      viaAgentIds: [handoff.giverAgentId],
      textAuthors: textAuthorsOf(answer.textAuthors),
      toldFor: null,
      async taken() {
        await moveHandoff(tx, handoff, { state: "working" });
        await markTaken(tx, answer);
      },
    };
  },

  async returned(tx, { sessionId, returns }) {
    const back = await untoldReturns(
      tx,
      returns as readonly HandoffReturnRef[],
      answersNotForAll,
    );
    if (!back?.every(({ handoff }) => handoff.giverSessionId === sessionId)) {
      return null;
    }
    const words = wordsBack(back);
    return (
      words && {
        ...words,
        // One message tells of what one turn handed on.
        toldFor: back[0]?.handoff.giverTurnSequence ?? null,
        async taken() {
          for (const one of back) await markTold(tx, one);
        },
      }
    );
  },

  async woke(tx, turnId) {
    const words = wordsBack(await toldToTurn(tx, turnId));
    if (words === null) throw new Error(`no handoff woke turn ${turnId}`);
    return words;
  },

  async heardIn(tx, sessionId) {
    return (await readInSession(tx, sessionId, INT4_MAX)).textAuthors;
  },
});
