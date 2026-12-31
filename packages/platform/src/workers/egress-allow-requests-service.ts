import {
  type CreateEgressAllowRequest,
  type CreateEgressAllowRequestResponse,
  type DecideEgressAllowRequest,
  type EgressAllowRequest,
  type ListAgentEgressAllowRequestsQuery,
  type ListAgentEgressAllowRequestsResponse,
  type ListEgressAllowRequestsQuery,
  type ListEgressAllowRequestsResponse,
  parseEgressDestinationId,
  type ReturnOpenEgressAllowRequestsResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  readsPresentTeamOnly,
  requireAllowedUnrecorded,
  requirePermitted,
  requirePermittedOnceConfirmed,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import { viewerFor } from "../sessions/index.ts";
import {
  type EgressDestinationService,
  egressHostOf,
  packagesRedirectHostRefused,
} from "./egress-destinations-service.ts";
import { egressEntryRulesOf } from "./egress-entry-rules.ts";
import type { EgressAllowRequestStore } from "./ports/egress-allow-requests.ts";
import type { EgressDestinationChange } from "./ports/egress-destinations.ts";

// Requests to allow an address an agent was refused. The agent's managers ask
// from the console, only for an address the agent was refused, and whoever
// asked for a turn, only for one that turn was refused; owners
// allow (through the allowed addresses' own judgment) or return them.
// Nothing here opens a connection: an allowed address is a row the egress
// proxy asks about.

export type EgressAllowRequestServiceDeps = {
  authorization: AuthorizationPolicy;
  store: EgressAllowRequestStore;
  /** What an address passes before it is allowed, as an owner's add does. */
  judge: EgressDestinationService["judge"];
  newId?: () => string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const refused = (
  code: "BAD_REQUEST" | "NOT_FOUND" | "REVISION_CONFLICT",
  reasonCode: string,
  message: string,
) =>
  new SessionServiceError(code, message, undefined, {
    reason_code: reasonCode,
  });

const REQUEST_CLOSED = () =>
  refused(
    "REVISION_CONFLICT",
    "request_closed",
    "This request was already allowed, returned or cancelled",
  );

const AGENT_NOT_FOUND = () =>
  refused(
    "NOT_FOUND",
    "agent_not_found",
    "This workspace has no agent with that id",
  );

// What each refusal an allow-request store answers becomes, whichever write
// answered it.
const REFUSALS = {
  not_found: NOT_FOUND,
  closed: REQUEST_CLOSED,
  actor_inactive: ACTOR_INACTIVE,
  agent_not_found: AGENT_NOT_FOUND,
  packages_redirect_host: packagesRedirectHostRefused,
  already_allowed: () =>
    refused(
      "REVISION_CONFLICT",
      "already_allowed",
      "This agent may already reach this address: an allowed address of the whole workspace or of this agent covers it",
    ),
  not_denied: () =>
    refused(
      "BAD_REQUEST",
      "not_denied",
      "This agent has no recorded refusal of this address. Once the agent is refused it again, its managers can ask for it",
    ),
  address_blocked: () =>
    refused(
      "REVISION_CONFLICT",
      "address_blocked",
      "A block row shuts this address, and a block wins over every allow. A workspace owner removes the block first",
    ),
  requesters_archived: () =>
    refused(
      "REVISION_CONFLICT",
      "requesters_archived",
      "Every agent that asked for this address is archived, so there is no agent to allow it for. Allow it for the whole workspace, or return it",
    ),
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    throw REFUSALS[result.outcome as Refusal]();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

/** The person behind a console session; an API key is refused. */
function personOf(caller: Caller): string {
  const user = consoleUserOf(caller);
  if (user === null) {
    throw consoleSessionRequired(
      "Address requests are made and decided from a signed-in console session, not with an API key",
    );
  }
  return user.id;
}

/**
 * The request as one who asked but does not manage the agent reads it: their
 * own ask, and of anyone else's only that it was made.
 */
const asAskerReads = (
  request: EgressAllowRequest,
  userId: string,
): EgressAllowRequest => ({
  ...request,
  agents: request.agents.map(
    ({ agent_id, requested_by, note, requested_at }) =>
      requested_by?.user_id === userId
        ? { agent_id, requested_by, note, requested_at }
        : { agent_id, requested_by: null, note: null, requested_at },
  ),
  last_returned: null,
});

/**
 * An agent's manager asks for an address that agent was refused, or whoever
 * asked for the turn it was refused in, while they may read that session.
 */
export const egressAllowAsk =
  ({
    authorization,
    store,
  }: Pick<EgressAllowRequestServiceDeps, "authorization"> & {
    store: Pick<EgressAllowRequestStore, "create" | "refusedTurnAskedBy">;
  }) =>
  async (
    caller: Caller,
    rawAgentId: string,
    body: CreateEgressAllowRequest,
  ): Promise<CreateEgressAllowRequestResponse> => {
    const agentId = rawAgentId.toLowerCase();
    const agent = { kind: "agent" as const, id: agentId };
    const { viewer } = await viewerFor(authorization, caller);
    const host = egressHostOf(body.host);
    const manages = await wouldAllow(
      authorization,
      caller,
      "egress_request.create",
      agent,
    );
    const person = consoleUserOf(caller);
    const sessionId =
      manages || person === null || host === null || !UUID.test(agentId)
        ? null
        : await store.refusedTurnAskedBy({
            viewer,
            userId: person.id,
            workspaceId: caller.ownerId,
            agentId,
            address: { host, port: body.port },
          });
    if (sessionId === null) {
      // An agent they are not shown answers as one that is not there.
      await requireAllowedUnrecorded(
        authorization,
        caller,
        "agent.read",
        agent,
      );
      await requirePermitted(
        authorization,
        caller,
        "egress_request.create",
        agent,
      );
    } else {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
    }
    const userId = personOf(caller);
    if (host === null) {
      throw refused(
        "BAD_REQUEST",
        "host_invalid",
        "An address is one exact name or IP address, with no wildcard, scheme, path or port (the port is its own field)",
      );
    }
    // A manager is allowed whatever the id names.
    const made = await store.create({
      viewer,
      principal: caller,
      actorUserId: userId,
      workspaceId: caller.ownerId,
      agentId,
      presentTeamOnly:
        manages &&
        (await readsPresentTeamOnly(
          authorization,
          caller,
          "egress_denial.read",
        )),
      host,
      port: body.port,
      note: body.note ?? null,
    });
    const { outcome, request } = accepted(made);
    return {
      outcome,
      request: manages ? request : asAskerReads(request, userId),
    };
  };

export function createEgressAllowRequestService(
  deps: EgressAllowRequestServiceDeps,
) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  async function manager(caller: Caller): Promise<EgressDestinationChange> {
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    return changeBy(caller);
  }

  const changeBy = (caller: Caller): EgressDestinationChange => ({
    principal: caller,
    actorUserId: personOf(caller),
    workspaceId: caller.ownerId,
  });

  return {
    create: egressAllowAsk(deps),

    /** What one agent asked, every state: the agent's team and the workspace's owners. */
    async listOfAgent(
      caller: Caller,
      rawAgentId: string,
      query: ListAgentEgressAllowRequestsQuery,
    ): Promise<ListAgentEgressAllowRequestsResponse> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "egress_denial.read", {
        kind: "agent",
        id: agentId,
      });
      personOf(caller);
      const page = await store.list({
        ...(await viewerFor(authorization, caller)),
        workspaceId: caller.ownerId,
        agentId,
        presentTeamOnly: await readsPresentTeamOnly(
          authorization,
          caller,
          "egress_denial.read",
        ),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
      });
      if (page === null) throw NOT_FOUND();
      return { items: page.items, next_cursor: page.nextCursor };
    },

    /**
     * The workspace's open (or closed) requests: owners. The days each was
     * refused on are those of the reader's `timeZone`; UTC's without it.
     */
    async list(
      caller: Caller,
      query: ListEgressAllowRequestsQuery,
      { timeZone }: { timeZone?: string } = {},
    ): Promise<ListEgressAllowRequestsResponse> {
      const change = await manager(caller);
      const page = await store.list({
        ...(await viewerFor(authorization, caller)),
        workspaceId: change.workspaceId,
        state: query.state,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
        ...(timeZone === undefined ? {} : { timeZone }),
      });
      if (page === null) throw NOT_FOUND();
      return {
        items: page.items,
        next_cursor: page.nextCursor,
        open_count: page.openCount,
      };
    },

    async decide(
      caller: Caller,
      rawId: string,
      body: DecideEgressAllowRequest,
    ): Promise<EgressAllowRequest> {
      const id = rawId.toLowerCase();
      if (body.decision === "return") {
        const change = await manager(caller);
        if (!UUID.test(rawId)) throw NOT_FOUND();
        const returned = await store.return({
          ...change,
          ...(await viewerFor(authorization, caller)),
          id,
          reason: body.reason,
        });
        if (returned.outcome !== "returned") {
          if (returned.outcome === "not_found") throw NOT_FOUND();
          if (returned.outcome === "closed") throw REQUEST_CLOSED();
          throw ACTOR_INACTIVE();
        }
        return returned.request;
      }
      const { change, network } = await requirePermittedOnceConfirmed(
        authorization,
        caller,
        "workspace.manage",
        { kind: "workspace", id: caller.ownerId },
        async () => {
          const change = changeBy(caller);
          if (!UUID.test(rawId)) throw NOT_FOUND();
          const address = await store.openAddress(change.workspaceId, id);
          if (address === null) throw NOT_FOUND();
          if (address === "closed") throw REQUEST_CLOSED();
          // Judged now, not when it was asked: an answer that changed since
          // refuses it here, and the request stays open.
          const { network } = await deps.judge(
            address.host,
            address.port,
            body.acknowledge_private === true,
          );
          return { change, network };
        },
      );
      const allowed = await store.allow({
        ...change,
        ...(await viewerFor(authorization, caller)),
        id,
        scope: body.scope,
        network,
        methods: egressEntryRulesOf(body).methods,
        newId: () => {
          const destination = parseEgressDestinationId(newId());
          if (destination === null) {
            throw new Error("a destination id is not a UUID");
          }
          return destination;
        },
      });
      return accepted(allowed).request;
    },

    /** Returns every open request of the workspace with one reason. */
    async returnOpen(
      caller: Caller,
      reason: string,
    ): Promise<ReturnOpenEgressAllowRequestsResponse> {
      const change = await manager(caller);
      const returned = await store.returnOpen({ ...change, reason });
      if (returned.outcome === "actor_inactive") throw ACTOR_INACTIVE();
      return { returned: returned.returned };
    },
  };
}

export type EgressAllowRequestService = ReturnType<
  typeof createEgressAllowRequestService
>;
