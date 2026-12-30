import type {
  EgressDenialReason,
  EgressLogDenied,
  EgressLogReached,
  ListAgentEgressLogQuery,
  ListEgressLogResponse,
  ListSessionRefusedAddressesResponse,
  ListWorkspaceEgressLogQuery,
  SessionRefusedAddress,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  readsPresentTeamOnly,
  requirePermitted,
  wouldAllow,
} from "../access-control/index.ts";
import { egressRecordsOf } from "./egress-denial-read.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import { viewerFor } from "./session-viewer.ts";

/** A refused line before what would open it is known. */
export type EgressLogRefusal = Omit<EgressLogDenied, "action" | "notice"> & {
  /** Its agent is archived or deleted, so no address is allowed for it. */
  agent_gone: boolean;
};

/** Of one workspace: whether an address is one of a kind. */
type AddressTest = (host: string, port: number) => boolean;

/** The addresses that go out by a route of Werft's own. */
export interface EgressLogRoutes {
  /** Those a credential or the packages route serves. */
  routed: (workspaceId: string) => Promise<AddressTest>;
  /** The model endpoints among them, which allowing opens all the same. */
  modelEndpoints: (workspaceId: string) => Promise<AddressTest>;
  /** The names the packages route's registries answer on. */
  packageHosts: readonly string[];
}

/** A session's refused address before what would open it is known. */
export type SessionRefusal = Omit<
  SessionRefusedAddress,
  "action" | "notice"
> & {
  agent_gone: boolean;
  /** Whether the reader is among those the request's answer is told to. */
  asked: boolean;
};

export interface EgressLogReadStore {
  /** The agent of the session's release; null for a session without one. */
  sessionAgent(sessionId: string): Promise<string | null>;
  /**
   * What each ended turn of the session was refused, by turn and then
   * address. With `ownOnly`, only of the turns that ran the reader's own
   * request, none for anyone who is no member of the workspace, and why a
   * request was returned only to whoever made it.
   */
  refusalsOfSession(input: {
    workspaceId: string;
    sessionId: string;
    agentId: string | null;
    presentTeamOnly: boolean;
    readerId: string;
    ownOnly: boolean;
  }): Promise<SessionRefusal[]>;
  /**
   * What the workspace's sessions reached and were refused, the latest day
   * first. Sessions are only those `viewer` may view. With `agentId`, that
   * agent's alone, and null when it is no live agent of the workspace;
   * `presentTeamOnly` leaves out what is of before its managing team came to
   * it, requests too.
   */
  list(
    input: {
      workspaceId: string;
      agentId?: string;
      presentTeamOnly?: boolean;
      viewer: SessionViewer;
    } & ListAgentEgressLogQuery,
  ): Promise<{
    items: (EgressLogReached | EgressLogRefusal)[];
    nextCursor: string | null;
  } | null>;
}

/** The refusals that allowing the address ends. */
const ENDED_BY_ALLOWING: ReadonlySet<EgressDenialReason | null> = new Set([
  // One a newer version recorded is not known not to be.
  null,
  "not_listed",
  "blocked",
  "method",
  "path",
  "rule_error",
  "not_connected",
  "keyless",
]);

/**
 * Why allowing a refused address would open nothing. A package registry's is
 * refused whatever its lines say; another route's only while the refusal is
 * the route's own, since a listed one may be held by the line's rules.
 */
export function egressLogNoticeOf(
  line: Pick<EgressLogRefusal, "host" | "last_reason" | "port">,
  {
    routed,
    model,
    packageHosts,
  }: { routed: AddressTest; model: AddressTest } & Pick<
    EgressLogRoutes,
    "packageHosts"
  >,
): EgressLogDenied["notice"] {
  const { host, port } = line;
  if (!routed(host, port) || model(host, port)) return null;
  if (packageHosts.includes(host)) return "packages_route";
  return line.last_reason === "not_listed" ? "credential_route" : null;
}

/** What of a refused line says what would open it. */
type Judged = Pick<
  EgressLogRefusal,
  | "agent_gone"
  | "agent_id"
  | "allowed"
  | "blocked"
  | "host"
  | "last_reason"
  | "port"
  | "request"
  | "secret_levels"
> & { asked?: SessionRefusal["asked"] | undefined };

/**
 * What the reader may do that would open a refused address. An open request is
 * asked for again only by a reader it is known not to answer.
 */
export function egressLogActionOf(
  line: Omit<Judged, "host" | "port"> & Pick<EgressLogDenied, "notice">,
  may: { allow: boolean; request: boolean },
): EgressLogDenied["action"] {
  const helps =
    line.last_reason === "key_rules"
      ? line.secret_levels.length === 0
      : ENDED_BY_ALLOWING.has(line.last_reason);
  if (
    line.agent_gone ||
    line.notice !== null ||
    line.blocked ||
    line.allowed ||
    !helps
  ) {
    return null;
  }
  if (may.allow) return "allow";
  const state = line.request?.state;
  return may.request &&
    line.agent_id !== null &&
    (state !== "open" || line.asked === false) &&
    state !== "allowed"
    ? "request"
    : null;
}

/** The access log: what agents' sessions reached outside and were refused. */
export function createEgressLogReadService(deps: {
  authorization: AuthorizationPolicy;
  store: EgressLogReadStore;
  routes: EgressLogRoutes;
}) {
  const { authorization, routes, store } = deps;
  const read = async (
    caller: Caller,
    agentId: string | undefined,
    scope: { kind: "workspace" | "agent"; id: string },
    query: ListAgentEgressLogQuery,
  ): Promise<ListEgressLogResponse> => {
    let presentTeamOnly = false;
    for (const [result, action] of [
      ["reached", "egress_access.read"],
      ["denied", "egress_denial.read"],
    ] as const) {
      if (query.result !== undefined && query.result !== result) continue;
      await requirePermitted(authorization, caller, action, scope);
      presentTeamOnly ||=
        scope.kind === "agent" &&
        (await readsPresentTeamOnly(authorization, caller, action));
    }
    const { viewer } = await viewerFor(authorization, caller);
    const page = await store.list({
      ...query,
      workspaceId: caller.ownerId,
      ...(agentId === undefined ? {} : { agentId }),
      presentTeamOnly,
      viewer,
    });
    // A manager is allowed whatever the id names.
    if (page === null) throw NOT_FOUND();
    if (!page.items.some((line) => line.result === "denied")) {
      return {
        items: page.items as EgressLogReached[],
        next_cursor: page.nextCursor,
      };
    }
    const judged = await judge(
      caller,
      await wouldAllow(authorization, caller, "egress_request.create", scope),
    );
    return {
      items: page.items.map((item) =>
        item.result === "reached" ? item : judged(item),
      ),
      next_cursor: page.nextCursor,
    };
  };
  /** Says of a refused line what would open it, and what the caller may do. */
  const judge = async (caller: Caller, request: boolean) => {
    const [routed, model, allow] = await Promise.all([
      routes.routed(caller.ownerId),
      routes.modelEndpoints(caller.ownerId),
      wouldAllow(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: caller.ownerId,
      }),
    ]);
    const { packageHosts } = routes;
    return <Line extends Judged>({ agent_gone, asked, ...line }: Line) => {
      const notice = egressLogNoticeOf(line, { routed, model, packageHosts });
      return {
        ...line,
        notice,
        action: egressLogActionOf(
          { ...line, agent_gone, asked, notice },
          { allow, request },
        ),
      };
    };
  };
  return {
    /**
     * Under a session's answers: every turn's to the workspace's owners and
     * the agent's managers, and to whoever else may read the session what
     * the turns they asked for themselves were refused.
     */
    async listSessionRefusedAddresses(
      caller: Caller,
      sessionId: string,
    ): Promise<ListSessionRefusedAddressesResponse> {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const person = consoleUserOf(caller);
      if (person === null) {
        throw consoleSessionRequired(
          "A session's refused addresses are read from a signed-in console session, not with an API key",
        );
      }
      const agentId = await store.sessionAgent(sessionId);
      const manages = await wouldAllow(
        authorization,
        caller,
        "egress_request.create",
        egressRecordsOf(caller, agentId),
      );
      const refusals = await store.refusalsOfSession({
        workspaceId: caller.ownerId,
        sessionId,
        agentId,
        presentTeamOnly:
          manages &&
          (await readsPresentTeamOnly(
            authorization,
            caller,
            "egress_denial.read",
          )),
        readerId: person.id,
        ownOnly: !manages,
      });
      const asks = { may_request_any: manages };
      if (refusals.length === 0) return { items: [], ...asks };
      return { items: refusals.map(await judge(caller, true)), ...asks };
    },

    /** Every agent's lines, or one's: the workspace's owners only. */
    listWorkspaceEgressLog: (
      caller: Caller,
      { agent_id, ...query }: ListWorkspaceEgressLogQuery,
    ) =>
      read(
        caller,
        agent_id?.toLowerCase(),
        { kind: "workspace", id: caller.ownerId },
        query,
      ),

    /**
     * One agent's lines: the workspace's owners, and the agent's managers and
     * members those of its present managing team's time.
     */
    listAgentEgressLog(
      caller: Caller,
      rawAgentId: string,
      query: ListAgentEgressLogQuery,
    ) {
      const agentId = rawAgentId.toLowerCase();
      return read(caller, agentId, { kind: "agent", id: agentId }, query);
    },
  };
}

export type EgressLogReadService = ReturnType<
  typeof createEgressLogReadService
>;
