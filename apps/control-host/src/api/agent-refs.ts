import type { SessionService } from "@werft-ai/platform";
import type { MiddlewareHandler } from "hono";
import type { ApiEnvironment } from "./app.ts";
import type { ApiOperationId } from "./openapi.ts";

/** Dotted paths into an operation's 2xx body; `*` is every item of a list. */
export interface AgentRefPaths {
  readonly agents?: readonly string[];
  readonly releases?: readonly string[];
}

const inConversation = (at: string): AgentRefPaths => ({
  agents: [`${at}.agent_id`, `${at}.sessions.*.agent_id`],
});

/**
 * Where an answer names an agent, or settings of one, to callers who may
 * read the answer but not every agent in it. `agent-refs.test.ts` fails for a
 * field of the API that is neither here nor behind a permission on the agent.
 */
export const AGENT_REF_PATHS: Partial<Record<ApiOperationId, AgentRefPaths>> = {
  listSessionAchievements: {
    agents: ["items.*.agent_id"],
    releases: ["items.*.agent_settings_id"],
  },
  reviewAchievement: {
    agents: ["achievement.agent_id"],
    releases: ["achievement.agent_settings_id"],
  },
  listSessionRefusedAddresses: { agents: ["items.*.agent_id"] },
  // One's own DM stays theirs to see when its agent no longer is.
  readSessionConversation: { agents: ["conversation.agent_id"] },
  listAchievementRules: { agents: ["items.*.agent_ids.*"] },
  listWatches: { agents: ["items.*.agent_id", "items.*.wait.agent_id"] },
  cancelWait: { agents: ["wait.agent_id"] },
  answerPendingRequest: { agents: ["approval.answered_by.agent_id"] },
  pauseRoutine: { agents: ["routine.agent_id"] },
  listRoutineCards: { agents: ["items.*.agent_id"] },
  pressRoutineCard: { agents: ["card.agent_id"] },
  listSkills: { agents: ["items.*.agents.*"] },
  listWorkspaceMcpServers: { agents: ["items.*.agents.*"] },
  listGitHubRepositories: { agents: ["catalog.*.agents.*"] },
  previewConversationHiding: inConversation("conversation"),
  hideConversation: inConversation("conversation"),
  deleteConversation: inConversation("conversation"),
  getHiddenConversation: inConversation("conversation"),
  listHiddenConversations: inConversation("items.*.conversation"),
};

export type HiddenAgentRefs = SessionService["hiddenAgentRefs"];

/**
 * `node` with `change` made to each id at `path`; a list drops its nulls. An
 * object there, `{ id, name }`, goes whole, and its list's `agent_count` with
 * it.
 */
function changeAt(
  node: unknown,
  [key, ...rest]: readonly string[],
  change: (id: string) => string | null,
): unknown {
  if (key === undefined) {
    if (typeof node === "string") return change(node);
    const id = (node as { id?: unknown } | null)?.id;
    return typeof id === "string" && change(id) === null ? null : node;
  }
  if (key === "*") {
    if (!Array.isArray(node)) return node;
    const items = node.map((item) => changeAt(item, rest, change));
    return rest.length > 0 ? items : items.filter((item) => item !== null);
  }
  if (typeof node !== "object" || node === null || !(key in node)) return node;
  const record = node as Record<string, unknown>;
  const changed = changeAt(record[key], rest, change);
  return {
    ...record,
    [key]: changed,
    ...(key === "agents" &&
      "agent_count" in record && {
        agent_count: (changed as unknown[]).length,
      }),
  };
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
