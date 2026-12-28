import type {
  EgressDenialReason,
  EgressLogDenied,
  EgressLogReached,
  ListAgentEgressLogQuery,
  ListEgressLogResponse,
  ListWorkspaceEgressLogQuery,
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

/** A refused line before what its reader may do is known. */
export type EgressLogRefusal = Omit<EgressLogDenied, "action">;

export interface EgressLogReadStore {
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

/** What the reader may do that would open a refused address. */
export function egressLogActionOf(
  line: Pick<
    EgressLogRefusal,
    | "agent_id"
    | "allowed"
    | "blocked"
    | "last_reason"
    | "request"
    | "secret_levels"
  >,
  may: { allow: boolean; request: boolean },
): EgressLogDenied["action"] {
  const helps =
    line.last_reason === "key_rules"
      ? line.secret_levels.length === 0
      : ENDED_BY_ALLOWING.has(line.last_reason);
  if (line.blocked || line.allowed || !helps) return null;
  if (may.allow) return "allow";
  const state = line.request?.state;
  return may.request &&
    line.agent_id !== null &&
    state !== "open" &&
    state !== "allowed"
    ? "request"
    : null;
}

/** The access log: what agents' sessions reached outside and were refused. */
export function createEgressLogReadService(deps: {
  authorization: AuthorizationPolicy;
  store: EgressLogReadStore;
}) {
  const { authorization, store } = deps;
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
    const may = {
      allow: await wouldAllow(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: caller.ownerId,
      }),
      request: await wouldAllow(
        authorization,
        caller,
        "egress_request.create",
        scope,
      ),
    };
    return {
      items: page.items.map((line) =>
        line.result === "reached"
          ? line
          : { ...line, action: egressLogActionOf(line, may) },
      ),
      next_cursor: page.nextCursor,
    };
  };
  return {
    /** Every agent's lines, or one's: the workspace's admins only. */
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
     * One agent's lines: the workspace's admins, and the agent's admins those
     * of its present managing team's time.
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
