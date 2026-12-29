import type {
  EgressAccessSummary,
  EgressRequester,
  EgressRequestFileQuery,
  EgressRequestLine,
  EgressRequestUnseen,
  ListEgressAccessesQuery,
  ListEgressAccessSummariesResponse,
  ListEgressRequestsQuery,
  ListEgressRequestsResponse,
  ListSessionEgressAccessesResponse,
  SessionEgressAccess,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  readsPresentTeamOnly,
  requirePermitted,
  wouldAllow,
} from "../access-control/index.ts";
import { egressRecordsOf } from "./egress-denial-read.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import { viewerFor } from "./session-viewer.ts";

type Page<T> = { items: T[]; nextCursor: string | null };

type RequestPage = Page<EgressRequestLine> & {
  unseen?: EgressRequestUnseen[];
  requesters?: EgressRequester[];
};

/** Lines read at once for a file. */
const FILE_CHUNK = 500;

export interface EgressAccessReadStore {
  /** The agent of the session's release; null for a session without one. */
  sessionAgent(sessionId: string): Promise<string | null>;
  /** Oldest first, by when it was first allowed and then its id. */
  listOfSession(input: {
    sessionId: string;
    route?: ListEgressAccessesQuery["route"];
    cursor?: string;
    limit: number;
  }): Promise<Page<SessionEgressAccess>>;
  /**
   * The workspace's sessions' addresses, one line per agent, route, route ref,
   * host, port and network, the latest reached first. With `agentId`, that
   * agent's alone, and null when it is no live agent of the workspace;
   * `presentTeamOnly` leaves out those of before its managing team came to it.
   * The turns of a line are of the sessions `viewer` may view, and left out
   * where they may view none.
   */
  summaries(input: {
    workspaceId: string;
    viewer: SessionViewer;
    agentId?: string;
    presentTeamOnly?: boolean;
    route?: ListEgressAccessesQuery["route"];
    cursor?: string;
    limit: number;
  }): Promise<Page<EgressAccessSummary> | null>;
  /**
   * The workspace's requests to API connections' addresses, the latest first:
   * the lines of the sessions `viewer` may view, and without a cursor or a
   * `requester_id` the totals of the others; `linesOnly` leaves out all but the
   * lines. With `agentId`, that agent's
   * alone, and null when it is no live agent of the workspace. Whatever shows
   * or exports these requests reads them here.
   */
  requests(
    input: {
      workspaceId: string;
      agentId?: string;
      /** As in `summaries`, the totals of the others too. */
      presentTeamOnly?: boolean;
      viewer: SessionViewer;
      linesOnly?: boolean;
    } & ListEgressRequestsQuery,
  ): Promise<RequestPage | null>;
}

/**
 * The addresses a session's engine reached outside, for its record. Only
 * whoever may read the session at all, and of them only the readers of the
 * agent's records: the workspace's owners and the agent's managers.
 */
export function createEgressAccessReadService(deps: {
  authorization: AuthorizationPolicy;
  store: EgressAccessReadStore;
}) {
  const { authorization, store } = deps;
  const pageOf = (query: ListEgressAccessesQuery) => ({
    ...(query.route === undefined ? {} : { route: query.route }),
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    limit: query.limit,
  });
  const summaryPage = (
    page: Page<EgressAccessSummary> | null,
  ): ListEgressAccessSummariesResponse => {
    if (page === null) throw NOT_FOUND();
    return { items: page.items, next_cursor: page.nextCursor };
  };
  const mayRead = (caller: Caller, agentId?: string) =>
    requirePermitted(
      authorization,
      caller,
      "egress_access.read",
      agentId === undefined
        ? { kind: "workspace", id: caller.ownerId }
        : { kind: "agent", id: agentId },
    );
  const requestPage = async (
    caller: Caller,
    of: ListEgressRequestsQuery & { agentId?: string; linesOnly?: boolean },
  ): Promise<ListEgressRequestsResponse> => {
    await mayRead(caller, of.agentId);
    const { viewer } = await viewerFor(authorization, caller);
    const page = await store.requests({
      ...of,
      ...(of.agentId === undefined
        ? {}
        : {
            presentTeamOnly: await readsPresentTeamOnly(
              authorization,
              caller,
              "egress_access.read",
            ),
          }),
      workspaceId: caller.ownerId,
      viewer,
    });
    if (page === null) throw NOT_FOUND();
    return {
      items: page.items,
      next_cursor: page.nextCursor,
      ...(page.unseen && { unseen: page.unseen }),
      ...(page.requesters && { requesters: page.requesters }),
    };
  };
  return {
    /** Every agent's requests: the workspace's owners only. */
    async listWorkspaceEgressRequests(
      caller: Caller,
      query: ListEgressRequestsQuery,
    ): Promise<ListEgressRequestsResponse> {
      return requestPage(caller, query);
    },

    /** One agent's requests: the workspace's owners and the agent's managers. */
    async listAgentEgressRequests(
      caller: Caller,
      rawAgentId: string,
      query: ListEgressRequestsQuery,
    ): Promise<ListEgressRequestsResponse> {
      return requestPage(caller, {
        ...query,
        agentId: rawAgentId.toLowerCase(),
      });
    },

    /**
     * Every line the list would show for the filters, a chunk at a time, the
     * latest first. What the caller may read is asked again for each chunk.
     */
    async *exportEgressRequests(
      caller: Caller,
      rawAgentId: string | null,
      query: Omit<EgressRequestFileQuery, "language">,
    ): AsyncGenerator<EgressRequestLine[]> {
      let cursor: string | null = null;
      do {
        const page: ListEgressRequestsResponse = await requestPage(caller, {
          ...query,
          ...(rawAgentId === null ? {} : { agentId: rawAgentId.toLowerCase() }),
          ...(cursor === null ? {} : { cursor }),
          limit: FILE_CHUNK,
          linesOnly: true,
        });
        yield page.items;
        cursor = page.next_cursor;
      } while (cursor !== null);
    },

    async listSessionEgressAccesses(
      caller: Caller,
      sessionId: string,
      query: ListEgressAccessesQuery,
    ): Promise<ListSessionEgressAccessesResponse> {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      await requirePermitted(
        authorization,
        caller,
        "egress_access.read",
        egressRecordsOf(caller, await store.sessionAgent(sessionId)),
      );
      const page = await store.listOfSession({
        sessionId,
        ...pageOf(query),
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },

    /** Every agent's lines: the workspace's owners only. */
    async listWorkspaceEgressAccesses(
      caller: Caller,
      query: ListEgressAccessesQuery,
    ): Promise<ListEgressAccessSummariesResponse> {
      await requirePermitted(authorization, caller, "egress_access.read", {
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

    /** One agent's lines: the workspace's owners and the agent's managers. */
    async listAgentEgressAccesses(
      caller: Caller,
      rawAgentId: string,
      query: ListEgressAccessesQuery,
    ): Promise<ListEgressAccessSummariesResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "egress_access.read", {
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
            "egress_access.read",
          ),
          ...pageOf(query),
        }),
      );
    },
  };
}

/**
 * For a session's detail: whether its reader may read the addresses it
 * reached. Asked without a record, as the screen asks with every read of the
 * detail.
 */
export async function egressAccessesAccess(
  authorization: AuthorizationPolicy,
  caller: Caller,
  session: { readonly agent?: { readonly id: string } | null },
) {
  return {
    egress_accesses_readable: await wouldAllow(
      authorization,
      caller,
      "egress_access.read",
      egressRecordsOf(caller, session.agent?.id ?? null),
    ),
  };
}

export type EgressAccessReadService = ReturnType<
  typeof createEgressAccessReadService
>;
