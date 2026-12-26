import type { ListSessionPushesResponse } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
} from "../../access-control/index.ts";
import type { SessionPushRecords } from "../ports/session-pushes.ts";

/** What a session pushed, for whoever may read the session. */
export function createSessionPushList(deps: {
  authorization: AuthorizationPolicy;
  records: Pick<SessionPushRecords, "list">;
}) {
  return async (
    caller: Caller,
    rawSessionId: string,
  ): Promise<ListSessionPushesResponse> => {
    const sessionId = rawSessionId.toLowerCase();
    await requirePermitted(deps.authorization, caller, "session.read", {
      kind: "session",
      id: sessionId,
    });
    return { items: await deps.records.list(caller.ownerId, sessionId) };
  };
}

export type SessionPushList = ReturnType<typeof createSessionPushList>;
