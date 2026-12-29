import type { ListAnswerChecksResponse } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
} from "../access-control/index.ts";
import type { AnswerCheckStore } from "./answer-check-store.ts";

/** Reads a session's answer checks for whoever may read the session. */
export function createAnswerCheckService(deps: {
  authorization: AuthorizationPolicy;
  store: Pick<AnswerCheckStore, "list">;
}) {
  return {
    async list(
      caller: Caller,
      rawSessionId: string,
    ): Promise<ListAnswerChecksResponse> {
      const sessionId = rawSessionId.toLowerCase();
      await requirePermitted(deps.authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      return { items: await deps.store.list(sessionId) };
    },
  };
}
export type AnswerCheckService = ReturnType<typeof createAnswerCheckService>;
