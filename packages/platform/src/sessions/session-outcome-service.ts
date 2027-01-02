import {
  type ListSessionGitHubRefusalsResponse,
  type ListSessionOutcomesResponse,
  type PaginationQuery,
  SESSION_GITHUB_REFUSALS_LIMIT,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
} from "../access-control/index.ts";
import type { SessionOutcomeStore } from "./ports/session-outcomes.ts";

/** What the session made, and why GitHub work of it was refused; reads only. */
export function createSessionOutcomeService(deps: {
  authorization: AuthorizationPolicy;
  store: SessionOutcomeStore;
}) {
  const read = (caller: Caller, sessionId: string) =>
    requirePermitted(deps.authorization, caller, "session.read", {
      kind: "session",
      id: sessionId,
    });
  return {
    async list(
      caller: Caller,
      rawSessionId: string,
      page: PaginationQuery,
    ): Promise<ListSessionOutcomesResponse> {
      const sessionId = rawSessionId.toLowerCase();
      await read(caller, sessionId);
      const listed = await deps.store.list(caller.ownerId, sessionId, page);
      if (listed === null) throw NOT_FOUND();
      return listed;
    },

    async refusals(
      caller: Caller,
      rawSessionId: string,
    ): Promise<ListSessionGitHubRefusalsResponse> {
      const sessionId = rawSessionId.toLowerCase();
      await read(caller, sessionId);
      const items = await deps.store.refusals(
        caller.ownerId,
        sessionId,
        SESSION_GITHUB_REFUSALS_LIMIT,
      );
      if (items === null) throw NOT_FOUND();
      return { items };
    },
  };
}

export type SessionOutcomeService = ReturnType<
  typeof createSessionOutcomeService
>;
