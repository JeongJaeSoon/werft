import type {
  ListSessionEgressDenialsQuery,
  ListSessionEgressDenialsResponse,
  SessionEgressDenial,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
} from "../access-control/index.ts";

export interface EgressDenialReadStore {
  /** The agent of the session's release; null for a session without one. */
  sessionAgent(sessionId: string): Promise<string | null>;
  /** Oldest first, by when it was refused and then its id. */
  listOfSession(input: {
    sessionId: string;
    cursor?: string;
    limit: number;
  }): Promise<{ items: SessionEgressDenial[]; nextCursor: string | null }>;
}

/**
 * The destinations the egress proxy refused a session, for its record. Only
 * whoever may read the session at all, and of them only the readers of the
 * agent's judgment records: the workspace's admins and the agent's admins.
 */
export function createEgressDenialReadService(deps: {
  authorization: AuthorizationPolicy;
  store: EgressDenialReadStore;
}) {
  const { authorization, store } = deps;
  return {
    async listSessionEgressDenials(
      caller: Caller,
      sessionId: string,
      query: ListSessionEgressDenialsQuery,
    ): Promise<ListSessionEgressDenialsResponse> {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const agentId = await store.sessionAgent(sessionId);
      await requirePermitted(
        authorization,
        caller,
        "egress_denial.read",
        agentId === null
          ? { kind: "workspace", id: caller.ownerId }
          : { kind: "agent", id: agentId },
      );
      const page = await store.listOfSession({
        sessionId,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },
  };
}

export type EgressDenialReadService = ReturnType<
  typeof createEgressDenialReadService
>;
