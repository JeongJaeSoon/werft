import {
  type AuthorizationPolicy,
  type Caller,
  type SessionReader,
  viewerFor,
} from "@werft-ai/platform";
import type { MiddlewareHandler } from "hono";
import type { ApiEnvironment } from "./app.ts";
import type { ApiOperationId } from "./openapi.ts";

/** Dotted paths into an operation's 2xx body; `*` is every item of a list. */
export interface AgentRefPaths {
  readonly agents?: readonly string[];
  readonly releases?: readonly string[];
}

const PUSH_REQUEST: AgentRefPaths = {
  agents: ["requested_by.agent_id", "resolved_by.agent_id"],
  releases: ["resolved_by.agent_release_id"],
};
const each = ({ agents, releases }: AgentRefPaths): AgentRefPaths => ({
  agents: agents?.map((path) => `items.*.${path}`) ?? [],
  releases: releases?.map((path) => `items.*.${path}`) ?? [],
});

/**
 * Where an answer names an agent, or a release of one, to callers who may
 * read the answer but not every agent in it. `agent-refs.test.ts` fails for a
 * field of the API that is neither here nor behind a permission on the agent.
 */
export const AGENT_REF_PATHS: Partial<Record<ApiOperationId, AgentRefPaths>> = {
  listSessionAchievements: {
    agents: ["items.*.agent_id"],
    releases: ["items.*.agent_release_id"],
  },
  reviewAchievement: {
    agents: ["achievement.agent_id"],
    releases: ["achievement.agent_release_id"],
  },
  listAchievementRules: { agents: ["items.*.agent_ids.*"] },
  listWatches: { agents: ["items.*.wait.agent_id"] },
  cancelWait: { agents: ["wait.agent_id"] },
  createPushRequest: PUSH_REQUEST,
  getPushRequest: PUSH_REQUEST,
  listPushRequests: each(PUSH_REQUEST),
  answerPendingRequest: { agents: ["approval.answered_by.agent_id"] },
  pauseRoutine: { agents: ["routine.agent_id"] },
};

/** Those of the ids given that name an agent the caller is not told of. */
export type HiddenAgentRefs = (
  caller: Caller,
  refs: { agentIds: readonly string[]; releaseIds: readonly string[] },
) => Promise<{
  agentIds: ReadonlySet<string>;
  releaseIds: ReadonlySet<string>;
}>;

export const hiddenAgentRefsFrom =
  (
    authorization: AuthorizationPolicy,
    reader: Pick<SessionReader, "hiddenAgentRefs">,
  ): HiddenAgentRefs =>
  async (caller, refs) => {
    const { viewer } = await viewerFor(authorization, caller);
    return reader.hiddenAgentRefs(caller.ownerId, viewer, {
      ...refs,
      sessionId: null,
    });
  };

/** `node` with `change` made to each id at `path`; a list drops its nulls. */
function changeAt(
  node: unknown,
  [key, ...rest]: readonly string[],
  change: (id: string) => string | null,
): unknown {
  if (key === undefined) return typeof node === "string" ? change(node) : node;
  if (key === "*") {
    if (!Array.isArray(node)) return node;
    const items = node.map((item) => changeAt(item, rest, change));
    return rest.length > 0 ? items : items.filter((item) => item !== null);
  }
  if (typeof node !== "object" || node === null || !(key in node)) return node;
  const record = node as Record<string, unknown>;
  return { ...record, [key]: changeAt(record[key], rest, change) };
}

/** Takes the agents the caller is not told of out of the operation's answer. */
export function withoutHiddenAgents({
  agents = [],
  releases = [],
}: AgentRefPaths): MiddlewareHandler<ApiEnvironment> {
  const change = (
    body: unknown,
    ofAgent: (id: string) => string | null,
    ofRelease: (id: string) => string | null,
  ) => {
    const changed = agents.reduce(
      (node, path) => changeAt(node, path.split("."), ofAgent),
      body,
    );
    return releases.reduce(
      (node, path) => changeAt(node, path.split("."), ofRelease),
      changed,
    );
  };
  return async (context, next) => {
    await next();
    if (!context.res.ok) return;
    const body = await context.res.clone().json();
    const agentIds: string[] = [];
    const releaseIds: string[] = [];
    const listing = (into: string[]) => (id: string) => {
      into.push(id);
      return id;
    };
    change(body, listing(agentIds), listing(releaseIds));
    if (agentIds.length + releaseIds.length === 0) return;
    const hidden = await context.get("hiddenAgentRefs")(context.get("caller"), {
      agentIds,
      releaseIds,
    });
    if (hidden.agentIds.size + hidden.releaseIds.size === 0) return;
    const shown = change(
      body,
      (id) => (hidden.agentIds.has(id.toLowerCase()) ? null : id),
      (id) => (hidden.releaseIds.has(id) ? null : id),
    );
    context.res = new Response(JSON.stringify(shown), context.res);
  };
}
