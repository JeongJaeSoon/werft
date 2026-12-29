import type {
  EgressDenialSummary,
  ListEgressDenialSummariesQuery,
  ListEgressDenialSummariesResponse,
  ListSessionEgressDenialsQuery,
  ListSessionEgressDenialsResponse,
  SessionEgressDenial,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  readsPresentTeamOnly,
  requirePermitted,
  wouldAllow,
} from "../access-control/index.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import { viewerFor } from "./session-viewer.ts";

export interface EgressDenialReadStore {
  /** The agent of the session's release; null for a session without one. */
  sessionAgent(sessionId: string): Promise<string | null>;
  /** Oldest first, by when it was refused and then its id. */
  listOfSession(input: {
    sessionId: string;
    cursor?: string;
    limit: number;
  }): Promise<{ items: SessionEgressDenial[]; nextCursor: string | null }>;
  /**
   * The workspace's sessions' refusals, one line per agent, host and port,
   * the latest day refused first. With `agentId`, that agent's alone, and null
   * when it is no live agent of the workspace; `presentTeamOnly` leaves out
   * those of before its managing team came to it. The turns of a line are of
   * the sessions `viewer` may view, and left out where they may view none.
   */
  summaries(input: {
    workspaceId: string;
    viewer: SessionViewer;
    agentId?: string;
    presentTeamOnly?: boolean;
    cursor?: string;
    limit: number;
  }): Promise<{
    items: EgressDenialSummary[];
    nextCursor: string | null;
  } | null>;
}

/**
 * The destinations the egress proxy refused a session, for its record. Only
 * whoever may read the session at all, and of them only the readers of the
 * agent's judgment records: the workspace's owners and the agent's managers.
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
        egressRecordsOf(caller, await store.sessionAgent(sessionId)),
      );
      const page = await store.listOfSession({
        sessionId,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },

    /** Every agent's lines: the workspace's owners only. */
    async listWorkspaceEgressDenials(
      caller: Caller,
      query: ListEgressDenialSummariesQuery,
    ): Promise<ListEgressDenialSummariesResponse> {
      await requirePermitted(authorization, caller, "egress_denial.read", {
        kind: "workspace",
        id: caller.ownerId,
      });
      return summaryPage(
        await store.summaries({
          workspaceId: caller.ownerId,
          ...(await viewerFor(authorization, caller)),
          ...pageOf(query),
        }),
      );
    },

    /**
     * One agent's lines: the workspace's owners, and the agent's managers those
     * of its present managing team's time.
     */
    async listAgentEgressDenials(
      caller: Caller,
      rawAgentId: string,
      query: ListEgressDenialSummariesQuery,
    ): Promise<ListEgressDenialSummariesResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "egress_denial.read", {
        kind: "agent",
        id: agentId,
      });
      // A manager is allowed whatever the id names.
      return summaryPage(
        await store.summaries({
          workspaceId: caller.ownerId,
          ...(await viewerFor(authorization, caller)),
          agentId,
          presentTeamOnly: await readsPresentTeamOnly(
            authorization,
            caller,
            "egress_denial.read",
          ),
          ...pageOf(query),
        }),
      );
    },
  };
}

const pageOf = (query: ListEgressDenialSummariesQuery) => ({
  ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
  limit: query.limit,
});

function summaryPage(
  page: { items: EgressDenialSummary[]; nextCursor: string | null } | null,
): ListEgressDenialSummariesResponse {
  if (page === null) throw NOT_FOUND();
  return { items: page.items, next_cursor: page.nextCursor };
}

/** The agent's judgment records, or the workspace's for a session without one. */
export function egressRecordsOf(caller: Caller, agentId: string | null) {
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
      egressRecordsOf(caller, session.agent?.id ?? null),
    ),
  };
}

export type EgressDenialReadService = ReturnType<
  typeof createEgressDenialReadService
>;
