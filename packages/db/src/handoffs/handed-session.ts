import {
  type HandoffId,
  type RequesterAuth,
  requesterAuthSchema,
  type SessionId,
} from "@werft-ai/contracts";
import { textAuthorsOf } from "@werft-ai/platform";
import type { HandedSessionParticipation } from "../sessions/index.ts";
import {
  lockHandoff,
  markTaken,
  moveHandoff,
  untakenMessage,
} from "./handoff-rows.ts";

/** The credential as kept; one that no longer reads names nobody's. */
const authOf = (stored: unknown): RequesterAuth | null =>
  requesterAuthSchema.safeParse(stored).data ?? null;

/**
 * What a handoff answers the acceptance of its session's input: the input
 * and the handoff's move commit together, so a session is opened, and an
 * answer taken, once.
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
      requesterAuth: authOf(handoff.askedAuth),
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
    await moveHandoff(tx, handoff, { state: "working" });
    await markTaken(tx, answer);
    return {
      requesterAuth: authOf(handoff.askedAuth),
      textAuthors: textAuthorsOf(answer.textAuthors),
    };
  },
};
