import type {
  ListSessionEgressDenialsQuery,
  ListSessionEgressDenialsResponse,
  SessionEgressDenial,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  wouldAllow,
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
      await requirePermitted(
        authorization,
        caller,
        "egress_denial.read",
        recordsOf(caller, await store.sessionAgent(sessionId)),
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

/** The agent's judgment records, or the workspace's for a session without one. */
function recordsOf(caller: Caller, agentId: string | null) {
  return agentId === null
    ? { kind: "workspace" as const, id: caller.ownerId }
    : { kind: "agent" as const, id: agentId };
}

/**
 * For a session's detail: whether its reader may read the refused
 * destinations. Asked without a record, as the screen asks with every read of
 * the detail.
 */
export async function egressDenialsAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  session: { readonly agent?: { readonly id: string } | null },
) {
  return {
    egress_denials_readable: await wouldAllow(
      authorization,
      caller,
      "egress_denial.read",
      recordsOf(caller, session.agent?.id ?? null),
    ),
  };
}

export type EgressDenialReadService = ReturnType<
  typeof createEgressDenialReadService
>;
