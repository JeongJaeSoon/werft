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
    store: Pick<ModelCallStore, "agentsHiddenFrom" | "agentsInside">;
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
  if (scope === "all") {
    for (const id of await store.agentsInside(workspaceId, userId)) {
      const allowed = await wouldAllow(
        authorization,
        actor,
        "usage.agent_read",
        { kind: "agent", id },
      );
      if (allowed) agentIds.push(id);
    }
  }
  return { reader: { ...as, agentIds, own: true }, everyAgent };
}
