import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";
import { viewerFor } from "../sessions/index.ts";
import type {
  ModelCallReader,
  ModelCallStore,
} from "./ports/model-call-store.ts";
import type { AgentUsageSpan } from "./ports/usage-reader.ts";

/**
 * Whose calls a person reads, asked of the policy each time: `me`, their own;
 * `all`, those of every agent whose usage they read too. Whether they may
 * read any is asked before.
 */
export async function modelCallReaderOf(
  {
    authorization,
    store,
  }: {
    authorization: AuthorizationPolicy;
    store: Pick<ModelCallStore, "agentsHiddenFrom" | "agentSpans">;
  },
  actor: Caller,
  userId: string,
  scope: "me" | "all",
): Promise<{ reader: ModelCallReader; everyAgent: boolean }> {
  const workspaceId = actor.ownerId;
  const [{ viewer }, everyAgent] = await Promise.all([
    viewerFor(authorization, actor),
    wouldAllow(authorization, actor, "usage.installation_read", {
      kind: "workspace",
      id: workspaceId,
    }),
  ]);
  const hiddenAgentIds = await store.agentsHiddenFrom(workspaceId, viewer);
  const as = { workspaceId, viewer, hiddenAgentIds };
  if (scope === "all" && everyAgent) {
    return { reader: { ...as, agentIds: null }, everyAgent };
  }
  const agentIds: string[] = [];
  const spans: AgentUsageSpan[] = [];
  if (scope === "all") {
    for (const span of await store.agentSpans(workspaceId, userId)) {
      // The policy judges the agent as it is managed now; a time that ended
      // is its team's, who may no longer be let into the agent.
      const allowed =
        span.until !== null ||
        (await wouldAllow(authorization, actor, "usage.agent_read", {
          kind: "agent",
          id: span.agentId,
        }));
      if (!allowed) continue;
      if (span.since === null && span.until === null) {
        agentIds.push(span.agentId);
      } else {
        spans.push(span);
      }
    }
  }
  return {
    reader: {
      ...as,
      agentIds,
      ...(spans.length > 0 && { spans }),
      own: true,
    },
    everyAgent,
  };
}
