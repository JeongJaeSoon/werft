import type { HandoffId, SessionId } from "@werft-ai/contracts";
import { type HandoffReturnRef, textAuthorsOf } from "@werft-ai/platform";
import type { HandedSessionParticipation } from "../sessions/index.ts";
import {
  markTold,
  type UntoldReturn,
  untoldReturn,
} from "./handoff-returns.ts";
import {
  askerOf,
  lockHandoff,
  markTaken,
  moveHandoff,
  onceEachAuthor,
  untakenMessage,
} from "./handoff-rows.ts";

/**
 * What a handoff answers the acceptance of its sessions' inputs: the input
 * and the handoff's move commit together, so a session is opened, and an
 * answer or what came back taken, once.
 */
export const handedSessions: HandedSessionParticipation = {
  async take(tx, { workspaceId, handoffId }) {
    const id = handoffId as HandoffId;
    const handoff = await lockHandoff(tx, { id });
    if (handoff?.workspaceId !== workspaceId || handoff.state !== "opening") {
      return null;
    }
    const request = await untakenMessage(tx, id, "request");
    if (request?.body == null) return null;
    return {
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
      requesterAuth: askerOf(handoff).auth,
      viaAgentIds: [handoff.giverAgentId],
      textAuthors: textAuthorsOf(answer.textAuthors),
      async taken() {
        await moveHandoff(tx, handoff, { state: "working" });
        await markTaken(tx, answer);
      },
    };
  },

  async returned(tx, { sessionId, returns }) {
    // In one order, as whoever else holds several of them takes them.
    const refs = [...(returns as readonly HandoffReturnRef[])].sort((a, b) =>
      a.id < b.id ? -1 : 1,
    );
    const back: UntoldReturn[] = [];
    for (const ref of refs) {
      const one = await untoldReturn(tx, ref);
      if (one?.handoff.giverSessionId !== sessionId) return null;
      back.push(one);
    }
    const [first] = back;
    if (first === undefined) return null;
    return {
      requesterAuth: askerOf(first.handoff).auth,
      viaAgentIds: [
        ...new Set(back.map(({ handoff }) => handoff.receiverAgentId)),
      ],
      textAuthors: onceEachAuthor(
        back.flatMap(({ word }) => textAuthorsOf(word?.textAuthors ?? null)),
      ),
      async taken() {
        for (const one of back) await markTold(tx, one);
      },
    };
  },
};
