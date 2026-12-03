import type {
  ListMemoryHarvestRefusalsQuery,
  ListMemoryHarvestRefusalsResponse,
} from "@werft-ai/contracts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

/** An agent's harvest refusals, for its admins; no body and no hash. */
export interface MemoryRefusalListStore {
  /**
   * Newest `last_at` first. A cursor the store did not mint throws
   * InvalidCursorError.
   */
  page(input: {
    workspaceId: string;
    agentId: string;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    items: ListMemoryHarvestRefusalsResponse["items"];
    nextCursor: string | null;
  }>;
}

/**
 * Who reads what a harvest left out of an agent's memory folder: whoever
 * manages the agent (admins and the agent's own admins), never a key.
 */
export function createMemoryRefusalListService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: MemoryRefusalListStore;
}) {
  const { authorization, agents, store } = deps;
  return {
    async listMemoryHarvestRefusals(
      caller: Caller,
      agentId: string,
      query: ListMemoryHarvestRefusalsQuery,
    ): Promise<ListMemoryHarvestRefusalsResponse> {
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
      // A manager is allowed whatever the id names; a deleted agent's rows
      // are not listed either.
      if ((await agents.get(caller.ownerId, agentId)) === null) {
        throw NOT_FOUND();
      }
      const page = await store.page({
        workspaceId: caller.ownerId,
        agentId,
        cursor: query.cursor,
        limit: query.limit,
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },
  };
}

export type MemoryRefusalListService = ReturnType<
  typeof createMemoryRefusalListService
>;
