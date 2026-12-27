import type {
  EndSessionPushRequest,
  ListSessionPushesResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { PushLookStore } from "../ports/push-looks.ts";
import type { SessionPushRecords } from "../ports/session-pushes.ts";
import { type PushActor, receiptBy } from "./push-decision.ts";

/** What a session pushed, for whoever may read the session. */
export function createSessionPushList(deps: {
  authorization: AuthorizationPolicy;
  records: Pick<SessionPushRecords, "list">;
  looks: Pick<PushLookStore, "endByPerson">;
}) {
  const { authorization, records, looks } = deps;
  const list = async (
    caller: Caller,
    rawSessionId: string,
  ): Promise<ListSessionPushesResponse> => {
    const sessionId = rawSessionId.toLowerCase();
    await requirePermitted(authorization, caller, "session.read", {
      kind: "session",
      id: sessionId,
    });
    return { items: await records.list(caller.ownerId, sessionId) };
  };
  return {
    list,

    /** A person who looked at GitHub says how an unconfirmed push ended. */
    async end(
      actor: PushActor,
      at: { sessionId: string; pushId: string },
      { pushed }: EndSessionPushRequest,
    ): Promise<ListSessionPushesResponse> {
      const sessionId = at.sessionId.toLowerCase();
      await requirePermitted(authorization, actor.caller, "session.control", {
        kind: "session",
        id: sessionId,
      });
      const ended = await looks.endByPerson({
        ownerId: actor.ownerId,
        sessionId,
        pushId: at.pushId.toLowerCase(),
        pushed,
        actor: receiptBy(actor).actor,
      });
      if (ended === null) throw NOT_FOUND();
      if (ended === "settled") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The push's end is known by now, or GitHub is still to be asked; read the list again",
        );
      }
      return list(actor.caller, sessionId);
    },
  };
}

export type SessionPushList = ReturnType<typeof createSessionPushList>;
